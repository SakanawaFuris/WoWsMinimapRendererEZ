// timeline_export.pyのtickフィールド't'は概ね1秒刻みの経過秒数として振る舞う
// （time_leftが1ずつ減る）ため、そのまま秒として扱って線形補間する。
import {
    SHOT_LOOKBACK_SECONDS,
    TORPEDO_MAX_LIFETIME_SECONDS,
    SMOKE_LOOKBACK_SECONDS,
    FRAG_DURATION_SECONDS,
} from './constants.js';

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function lerpAngleDeg(a, b, t) {
    let diff = ((b - a + 540) % 360) - 180;
    return a + diff * t;
}

// tick配列（tでソート済み）からt <= targetTの最後のindexを二分探索で求める。
export function lowerBoundIndex(ticks, targetT) {
    let lo = 0;
    let hi = ticks.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (ticks[mid].t < targetT) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

function smokeExtent(smoke) {
    const pts = smoke.points;
    if (!pts || pts.length === 0) return null;
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
        sx += p[0];
        sy += p[1];
    }
    const cx = sx / pts.length;
    const cy = sy / pts.length;
    let maxDist = 0;
    for (const p of pts) {
        const d = Math.hypot(p[0] - cx, p[1] - cy);
        if (d > maxDist) maxDist = d;
    }
    return { x: cx, y: cy, radius: smoke.radius + maxDist };
}

export class Timeline {
    constructor(data) {
        this.meta = data.meta;
        this.ticks = data.ticks.slice().sort((a, b) => a.t - b.t);
        this.minT = this.ticks.length ? this.ticks[0].t : 0;
        this.maxT = this.ticks.length ? this.ticks[this.ticks.length - 1].t : 0;
        this._cursor = 0;
    }

    get duration() {
        return Math.max(0, this.maxT - this.minT);
    }

    /**
     * time: 再生開始からの経過秒数（0 <= time <= duration）
     * 戻り値: 前後のtickをvehiclesについて線形補間した{t, vehicles}
     */
    sample(time) {
        const targetT = this.minT + Math.min(Math.max(time, 0), this.duration);
        const ticks = this.ticks;

        if (ticks.length === 0) {
            return { t: targetT, vehicles: [] };
        }

        // 単調増加アクセスを想定したカーソルキャッシュ（毎フレーム二分探索を避ける)
        if (this._cursor >= ticks.length - 1 || ticks[this._cursor].t > targetT) {
            this._cursor = 0;
        }
        while (
            this._cursor < ticks.length - 2 &&
            ticks[this._cursor + 1].t <= targetT
        ) {
            this._cursor++;
        }

        const a = ticks[this._cursor];
        const b = ticks[Math.min(this._cursor + 1, ticks.length - 1)];
        const span = b.t - a.t;
        const t = span > 0 ? (targetT - a.t) / span : 0;

        const bById = new Map(b.vehicles.map((v) => [v.id, v]));
        const vehicles = a.vehicles.map((va) => {
            const vb = bById.get(va.id) || va;
            return {
                id: va.id,
                player_id: va.player_id,
                relation: va.relation,
                alive: t < 0.5 ? va.alive : vb.alive,
                visible: t < 0.5 ? va.visible : vb.visible,
                x: lerp(va.x, vb.x, t),
                y: lerp(va.y, vb.y, t),
                yaw: lerpAngleDeg(va.yaw, vb.yaw, t),
                hp: lerp(va.hp, vb.hp, t),
            };
        });

        return { t: targetT, vehicles, rawTick: a };
    }

    /**
     * 指定時刻付近で有効な演出イベント（砲弾/魚雷/煙幕/撃沈）をまとめて返す。
     * sample()とは独立に二分探索するため、シークの前後どちらから呼んでも正しく動く。
     */
    activeEvents(time) {
        const ticks = this.ticks;
        const targetT = this.minT + Math.min(Math.max(time, 0), this.duration);
        if (ticks.length === 0) {
            return { shots: [], torpedoes: [], smokes: [], frags: [] };
        }

        const shots = [];
        const frags = [];
        const torpedoes = [];
        const maxLookback = Math.max(SHOT_LOOKBACK_SECONDS, FRAG_DURATION_SECONDS, TORPEDO_MAX_LIFETIME_SECONDS);
        const scanStart = lowerBoundIndex(ticks, targetT - maxLookback);
        for (let i = scanStart; i < ticks.length; i++) {
            const tick = ticks[i];
            if (tick.t > targetT) break;
            const elapsed = targetT - tick.t;

            for (const s of tick.shots) {
                if (elapsed <= s.t_time) {
                    shots.push({ ...s, tickT: tick.t, elapsed });
                }
            }
            for (const f of tick.frags) {
                if (elapsed <= FRAG_DURATION_SECONDS) {
                    const vehicle = tick.vehicles.find((v) => v.id === f.killed_id);
                    frags.push({
                        ...f,
                        tickT: tick.t,
                        elapsed,
                        x: vehicle ? vehicle.x : null,
                        y: vehicle ? vehicle.y : null,
                    });
                }
            }
            // 魚雷: 実データは検出tickに一度だけ出現し、以降の位置更新は生データに含まれない
            // （2Dレンダラー側もyaw/speed_bwから毎tick自前で外挿している）。3D側も同じ物理で
            // 発射地点から直線運動を外挿する。yawはラジアン単位（renderer/layers/torpedo.pyで
            // radians(90)と直接演算されているため確認済み。ship.yawの度数とは単位が違う点に注意）。
            if (elapsed <= TORPEDO_MAX_LIFETIME_SECONDS) {
                for (const tp of tick.torpedoes) {
                    const angle = tp.yaw - Math.PI / 2;
                    const vx = tp.speed_bw * Math.cos(angle);
                    const vy = -tp.speed_bw * Math.sin(angle);
                    // シーン規約 sceneX=worldX, sceneZ=-worldY のもとで
                    // ローカル前方-Zをヘディングに向けるには rotation.y = atan2(-vx, vy)
                    // （ships.js/actionCamera.jsと同じ導出）。
                    torpedoes.push({
                        shot_id: tp.shot_id,
                        owner_id: tp.owner_id,
                        x: tp.origin[0] + vx * elapsed,
                        y: tp.origin[1] + vy * elapsed,
                        headingRad: Math.atan2(-vx, vy),
                    });
                }
            }
        }

        // 煙幕はtick間で同一entity_idの位置を線形補間する（艦と同じ手法。実データで
        // 同一entity_idが数十〜100tick超にわたり継続することを確認済み）。
        const idxB = Math.min(lowerBoundIndex(ticks, targetT), ticks.length - 1);
        const idxA = ticks[idxB] && ticks[idxB].t === targetT ? idxB : Math.max(0, idxB - 1);
        const a = ticks[idxA];
        const b = ticks[Math.min(idxA + 1, ticks.length - 1)];
        const span = b.t - a.t;
        const t = span > 0 ? Math.min(1, Math.max(0, (targetT - a.t) / span)) : 0;

        const smokes = [];
        if (targetT - a.t <= SMOKE_LOOKBACK_SECONDS + span) {
            const bSmokeById = new Map(b.smokes.map((sm) => [sm.entity_id, sm]));
            const seen = new Set();
            for (const sa of a.smokes) {
                seen.add(sa.entity_id);
                const extA = smokeExtent(sa);
                if (!extA) continue;
                const sb = bSmokeById.get(sa.entity_id);
                if (sb) {
                    const extB = smokeExtent(sb);
                    smokes.push({
                        entity_id: sa.entity_id,
                        x: lerp(extA.x, extB.x, t),
                        y: lerp(extA.y, extB.y, t),
                        radius: lerp(extA.radius, extB.radius, t),
                    });
                } else {
                    smokes.push({ entity_id: sa.entity_id, ...extA });
                }
            }
            for (const sb of b.smokes) {
                if (!seen.has(sb.entity_id)) {
                    const extB = smokeExtent(sb);
                    if (extB) smokes.push({ entity_id: sb.entity_id, ...extB });
                }
            }
        }

        return { shots, torpedoes, smokes, frags };
    }
}
