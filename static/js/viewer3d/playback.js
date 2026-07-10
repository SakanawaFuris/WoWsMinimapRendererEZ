// timeline_export.pyのtickフィールド't'は概ね1秒刻みの経過秒数として振る舞う
// （time_leftが1ずつ減る）ため、そのまま秒として扱って線形補間する。
import {
    SHOT_LOOKBACK_SECONDS,
    TORPEDO_MAX_LIFETIME_SECONDS,
    SMOKE_LOOKBACK_SECONDS,
    FRAG_DURATION_SECONDS,
    OFFMAP_SENTINEL_X,
    OFFMAP_SENTINEL_Y,
} from './constants.js';

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function lerpAngleDeg(a, b, t) {
    let diff = ((b - a + 540) % 360) - 180;
    return a + diff * t;
}

function isSentinelVehicle(v) {
    return v.x === OFFMAP_SENTINEL_X && v.y === OFFMAP_SENTINEL_Y;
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
     * vehicleIdについて、tick index <= fromIndexの範囲で直近にvisible=trueだった
     * tickでの位置(x,y,yaw)を探す（未検知中は最終目撃位置に艦を固定表示するため）。
     * 見つからなければnull（一度も検知されていない、など）。
     * シーク（時間を巻き戻す操作）でも正しく動くよう、キャッシュせず毎回ticks配列を
     * 遡ってスキャンする（実測では直近数tick以内に見つかることがほとんどで、
     * 60fpsループでも問題にならない）。
     */
    _findLastVisiblePosition(vehicleId, fromIndex) {
        const ticks = this.ticks;
        for (let i = Math.min(fromIndex, ticks.length - 1); i >= 0; i--) {
            const v = ticks[i].vehicles.find((veh) => veh.id === vehicleId);
            if (v && v.visible) {
                return { x: v.x, y: v.y, yaw: v.yaw };
            }
        }
        return null;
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
            const alive = t < 0.5 ? va.alive : vb.alive;
            const visible = t < 0.5 ? va.visible : vb.visible;

            // 生存中だが未検知の艦は、現在の実座標を追い続けず最終目撃位置に固定する
            // （未検知中でもリプレイデータには実座標が残っているが、それをそのまま
            // 表示すると本来見えないはずの位置が分かってしまう。実データで
            // 「生存・未検知・実座標あり」のケースを確認済み）。
            //
            // 番兵座標(-2500,-2500)は「未検知」を表すダミー値であって実際の移動経路ではない。
            // 片方だけが番兵のtick間でそのまま線形補間すると、初検知/見失いの瞬間に
            // 艦が番兵座標(盤面の隅)から実座標へ一直線に「飛んでくる/飛び去る」ような
            // 見た目になってしまう（実機で発覚。カメラの俯瞰framingがこの一瞬だけの
            // 番兵寄りの座標を拾ってしまい、画角が不自然に広がる副作用もあった）。
            // 番兵⇔実座標の遷移では補間せず、意味のある側の座標へ直接スナップする。
            const vaSentinel = isSentinelVehicle(va);
            const vbSentinel = isSentinelVehicle(vb);
            let x, y, yaw;
            if (vaSentinel && !vbSentinel) {
                x = vb.x; y = vb.y; yaw = vb.yaw; // 出現の瞬間: 実座標へ直接スナップ
            } else if (!vaSentinel && vbSentinel) {
                x = va.x; y = va.y; yaw = va.yaw; // 見失う瞬間: 直前の実座標を保持
            } else {
                x = lerp(va.x, vb.x, t);
                y = lerp(va.y, vb.y, t);
                yaw = lerpAngleDeg(va.yaw, vb.yaw, t);
            }
            let isGhost = false;
            if (alive && !visible) {
                const known = this._findLastVisiblePosition(va.id, this._cursor);
                if (known) {
                    x = known.x;
                    y = known.y;
                    yaw = known.yaw;
                    isGhost = true;
                }
            }

            return {
                id: va.id,
                player_id: va.player_id,
                relation: va.relation,
                alive,
                visible,
                isGhost,
                x,
                y,
                yaw,
                hp: lerp(va.hp, vb.hp, t),
                healHp: lerp(va.heal_hp || 0, vb.heal_hp || 0, t),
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
                    // （ships.jsと同じ導出）。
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

        // 煙幕: 2Dレンダラー(renderer/layers/smoke.py)はpoints配列の各点に同じ固定半径の円を
        // 1つずつ描く（軌跡に沿って同サイズの円が並ぶ、細長い煙の帯）。以前の3D実装はpointsを
        // 重心1点に圧縮し「重心から最遠点までの距離」を半径にしていたため、展開が進むほど
        // 発生地点から円が広がっていくように見える不具合があった。実データではpointsは
        // 追加専用（tick間でジッターせず、展開終了後は不変）なので、tick間補間はせず
        // 直近tickのpoints/radiusをそのまま使えばよい。
        const idxB = Math.min(lowerBoundIndex(ticks, targetT), ticks.length - 1);
        const idxA = ticks[idxB] && ticks[idxB].t === targetT ? idxB : Math.max(0, idxB - 1);
        const a = ticks[idxA];
        const b = ticks[Math.min(idxA + 1, ticks.length - 1)];
        const span = b.t - a.t;

        const smokes = [];
        if (targetT - a.t <= SMOKE_LOOKBACK_SECONDS + span) {
            const seen = new Set();
            for (const sa of a.smokes) {
                seen.add(sa.entity_id);
                if (!sa.points || sa.points.length === 0) continue;
                smokes.push({ entity_id: sa.entity_id, points: sa.points, radius: sa.radius });
            }
            for (const sb of b.smokes) {
                if (!seen.has(sb.entity_id) && sb.points && sb.points.length > 0) {
                    smokes.push({ entity_id: sb.entity_id, points: sb.points, radius: sb.radius });
                }
            }
        }

        return { shots, torpedoes, smokes, frags };
    }
}
