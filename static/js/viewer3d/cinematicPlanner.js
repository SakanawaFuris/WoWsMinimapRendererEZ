// シネマティックカメラのカット表(EDL)を事前コンパイルする純粋ロジック。
// 3D_VIEWER_PLAN.md「シネマティックカメラ実装仕様」の翻訳実装。
//
// 入力: Timeline インスタンス(playback.js)。THREE.js には依存しない
// （WebGL不可のサンドボックスでも実データで検証できるようにするための設計）。
// 出力: buildCutList() が返すカット配列。時刻は Timeline.sample()/activeEvents() と
// 同じ「経過秒数(0 <= t <= duration)」基準（tick.t の絶対値ではない）。
//
// カットの種類:
//   ESTABLISHING: 生存中の全艦を俯瞰。subjectなし
//   ENGAGEMENT:  加害艦(attackerId)と被害艦(targetId)を同一画面に収める
//   TORPEDO:     被害艦(targetId)と魚雷群(torpedoShotIds)を収める。attackerIdは魚雷の発射艦
//   KILL:        撃沈のENGAGEMENT版（fraggerId=attackerId, killedId=targetId）
//   FIRE / IMPACT: 超長距離撃沈をFIRE(加害艦単独)→IMPACT(被害艦単独)の2カットに分割したもの
//
// 各カットは以下のフィールドを持つ（typeによって一部無関係なフィールドはundefined）:
//   { tStart, tEnd, type, attackerId, targetId, sideSign, torpedoShotIds,
//     oneSidedInvalid: 'attacker'|'target'|null }
//
// oneSidedInvalid はカット開始時点でどちらかの被写体が無効だった場合に固定される
// （フォールバック連鎖はcinematicCamera.js側で解釈する）。

import { lowerBoundIndex } from './playback.js';
import {
    OFFMAP_SENTINEL_X,
    OFFMAP_SENTINEL_Y,
    CINEMATIC_ACTION_SHOT_MIN_SECONDS,
    CINEMATIC_ACTION_SHOT_MAX_SECONDS,
    CINEMATIC_ESTABLISHING_MIN_SECONDS,
    CINEMATIC_ESTABLISHING_MAX_SECONDS,
    CINEMATIC_KILL_LEAD_SECONDS,
    CINEMATIC_KILL_LEAD_MAX_SECONDS,
    CINEMATIC_IMPACT_GRACE_SECONDS,
    CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS,
    CINEMATIC_KILL_LINGER_SECONDS,
    CINEMATIC_STALE_SECONDS,
    CINEMATIC_DIRECT_CUT_MIN_SCORE,
    CINEMATIC_ENGAGE_WINDOW_SECONDS,
    CINEMATIC_TORPEDO_LOOKAHEAD_SECONDS,
    CINEMATIC_TORPEDO_THREAT_RADIUS,
    CINEMATIC_SCORE_PER_SHELL,
    CINEMATIC_SCORE_PER_SHELL_CAP,
    CINEMATIC_SCORE_TORPEDO_THREAT,
    CINEMATIC_SCORE_LOW_HP_MAX,
    CINEMATIC_SCORE_REPEAT_PENALTY,
    CINEMATIC_KILL_SPLIT_DISTANCE,
    CINEMATIC_FIRE_SHOT_SECONDS,
    CINEMATIC_SHOT_TARGET_MATCH_RADIUS,
    CINEMATIC_TORPEDO_CA_SAMPLE_SECONDS,
} from './constants.js';

function dist(ax, ay, bx, by) {
    return Math.hypot(ax - bx, ay - by);
}

function isSentinel(v) {
    return v.x === OFFMAP_SENTINEL_X && v.y === OFFMAP_SENTINEL_Y;
}

// 一般的な被写体有効性: alive かつ visible かつ非番兵（ゴースト凍結中は
// playback.js側でvisible=falseのまま位置だけ凍結される実装なので、visibleチェックで
// ゴースト状態も自動的に弾かれる）。
function isValidSubject(v) {
    return !!v && v.alive && v.visible && !isSentinel(v);
}

// KILLの被害艦(killed)専用: 死亡直後もLINGER秒は被写体として使い続けたいので
// aliveは見ない（visible/非番兵のみ判定）。
function isValidKillVictim(v) {
    return !!v && v.visible && !isSentinel(v);
}

function vehicleIn(tick, id) {
    return tick.vehicles.find((v) => v.id === id) || null;
}

function tickIndexAtOrBefore(ticks, t) {
    // lowerBoundIndex: 最初に tick.t >= t となるindex。
    // 「t以下の最後」が欲しいので1つ前に寄せる。
    const idx = lowerBoundIndex(ticks, t);
    if (idx >= ticks.length) return ticks.length - 1;
    if (ticks[idx].t === t) return idx;
    return Math.max(0, idx - 1);
}

function clampNum(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
}

/**
 * timeline全体からカット表(EDL)を決定的に生成する。
 */
export function buildCutList(timeline) {
    const ticks = timeline.ticks;
    const T0 = timeline.minT;
    const duration = timeline.duration;

    if (ticks.length === 0 || duration <= 0) {
        return [{ tStart: 0, tEnd: Math.max(0.001, duration), type: 'ESTABLISHING' }];
    }

    const relationById = new Map(timeline.meta.players.map((p) => [p.ship_id, p.relation]));
    const maxHealthById = new Map(timeline.meta.players.map((p) => [p.ship_id, p.max_health || 1]));
    const allShipIds = timeline.meta.players.map((p) => p.ship_id);

    // ---- Step 1: 砲弾の着弾座標から被害艦(target)を解決する ----
    // shots[]にはtarget艦のIDが無く、origin/destination/t_time/owner_idのみのため、
    // 着弾座標に最も近い（owner以外の）艦を被害艦とみなす。
    const shotEvents = [];
    for (const tick of ticks) {
        for (const s of tick.shots) {
            const impactT = tick.t + s.t_time;
            const impactTick = ticks[tickIndexAtOrBefore(ticks, impactT)];
            let bestId = null;
            let bestDist = Infinity;
            for (const v of impactTick.vehicles) {
                if (v.id === s.owner_id) continue;
                const d = dist(v.x, v.y, s.destination[0], s.destination[1]);
                if (d < bestDist) {
                    bestDist = d;
                    bestId = v.id;
                }
            }
            const targetId = bestDist <= CINEMATIC_SHOT_TARGET_MATCH_RADIUS ? bestId : null;
            shotEvents.push({
                tickT: tick.t,
                impactT,
                tTime: s.t_time,
                ownerId: s.owner_id,
                targetId,
                origin: s.origin,
                destination: s.destination,
            });
        }
    }

    // ---- Step 2: 魚雷の最接近時刻(tCA)を艦ごとに事前計算する ----
    // 魚雷はyaw(ラジアン)/speed_bwから直線運動として外挿する（playback.jsのactiveEventsと
    // 同じ物理式）。判定基準は発射時刻ではなく最接近時刻なので、ここで敵艦ごとの
    // 最接近距離・時刻を求めておく。
    const torpedoThreats = [];
    const torpedoOriginById = new Map(); // shot_id -> [x, y]（sideSign計算・カメラ用の発射点）
    for (const tick of ticks) {
        for (const tp of tick.torpedoes) {
            torpedoOriginById.set(tp.shot_id, tp.origin);
            const t0 = tick.t;
            const ownerRelation = relationById.get(tp.owner_id);
            const angle = tp.yaw; // ラジアン。世界座標での方位角規約はship.yaw(度)と同じ(0=+Y,90=+X)
            const vx = tp.speed_bw * Math.sin(angle);
            const vy = tp.speed_bw * Math.cos(angle);
            const validEnd = t0 + 60; // TORPEDO_MAX_LIFETIME_SECONDS相当（playback.jsと合わせる）

            for (const targetId of allShipIds) {
                if (targetId === tp.owner_id) continue;
                if (relationById.get(targetId) === ownerRelation) continue; // 同陣営は脅威対象外

                let bestDist = Infinity;
                let bestT = t0;
                for (let t = t0; t <= validEnd; t += CINEMATIC_TORPEDO_CA_SAMPLE_SECONDS) {
                    const idx = tickIndexAtOrBefore(ticks, t);
                    const v = vehicleIn(ticks[idx], targetId);
                    if (!v || !v.alive) continue;
                    const tx = tp.origin[0] + vx * (t - t0);
                    const ty = tp.origin[1] + vy * (t - t0);
                    const d = dist(tx, ty, v.x, v.y);
                    if (d < bestDist) {
                        bestDist = d;
                        bestT = t;
                    }
                }
                if (bestDist <= CINEMATIC_TORPEDO_THREAT_RADIUS) {
                    torpedoThreats.push({
                        shotId: tp.shot_id,
                        ownerId: tp.owner_id,
                        targetId,
                        detectionT: t0,
                        tCA: bestT,
                        dCA: bestDist,
                    });
                }
            }
        }
    }

    // ---- Step 3: KILLショットのピン留め ----
    const killBlocks = [];
    for (const tick of ticks) {
        for (const frag of tick.frags) {
            const fragTimeAbs = tick.t;
            const fragRel = fragTimeAbs - T0;

            // 致命斉射: fragger→killedの砲弾でfrag時刻±2秒に着弾するもの
            const fatalCandidates = shotEvents.filter(
                (se) => se.ownerId === frag.fragger_id
                    && se.targetId === frag.killed_id
                    && Math.abs(se.impactT - fragTimeAbs) <= 2
            );
            let lead = CINEMATIC_KILL_LEAD_SECONDS;
            let fatalShot = null;
            if (fatalCandidates.length > 0) {
                fatalShot = fatalCandidates.reduce((a, b) => (a.tTime > b.tTime ? a : b));
                lead = clampNum(fatalShot.tTime + 1, CINEMATIC_KILL_LEAD_SECONDS, CINEMATIC_KILL_LEAD_MAX_SECONDS);
            }

            const startRel = Math.max(0, fragRel - lead);
            const endRel = Math.min(duration, fragRel + CINEMATIC_KILL_LINGER_SECONDS);

            const idx = tickIndexAtOrBefore(ticks, fragTimeAbs);
            const fraggerV = vehicleIn(ticks[idx], frag.fragger_id);
            const killedV = vehicleIn(ticks[idx], frag.killed_id);
            const pairDist = (fraggerV && killedV) ? dist(fraggerV.x, fraggerV.y, killedV.x, killedV.y) : Infinity;

            killBlocks.push({
                fragRel,
                startRel,
                endRel,
                fraggerId: frag.fragger_id,
                killedId: frag.killed_id,
                fatalShot,
                pairDist,
                fraggerValid: isValidSubject(fraggerV),
                killedValid: isValidKillVictim(killedV),
            });
        }
    }
    killBlocks.sort((a, b) => a.startRel - b.startRel);
    // 区間が重なる場合は後のKILLの開始を前のKILLの終了に繰り下げて連結。
    // 3隻以上が同一tickで同時に轟沈する（相打ち・衝突等）場合、単純に開始を
    // 繰り下げるだけだと後続のブロックがLEAD/LINGERを使い切って尺ゼロに潰れ、
    // そのfragのKILLショットが無言で消えてしまう。それを防ぐため、繰り下げ後も
    // 最低LINGER秒分の尺は必ず確保する（連鎖的に後続もこの最低尺を守って繰り下がる）
    for (let i = 1; i < killBlocks.length; i++) {
        if (killBlocks[i].startRel < killBlocks[i - 1].endRel) {
            killBlocks[i].startRel = killBlocks[i - 1].endRel;
            const minEnd = killBlocks[i].startRel + CINEMATIC_KILL_LINGER_SECONDS;
            if (killBlocks[i].endRel < minEnd) {
                killBlocks[i].endRel = minEnd;
            }
        }
    }

    function killBlockToCuts(block) {
        // 両方無効ならこのfragのピン留め自体をスキップ（隙間埋めに任せる）
        if (!block.fraggerValid && !block.killedValid) return [];
        if (block.endRel <= block.startRel) return [];

        if (block.pairDist > CINEMATIC_KILL_SPLIT_DISTANCE) {
            const fireEndRaw = block.fatalShot
                ? (block.fatalShot.tickT - T0) + CINEMATIC_FIRE_SHOT_SECONDS
                : block.startRel + CINEMATIC_FIRE_SHOT_SECONDS;
            const fireEnd = clampNum(fireEndRaw, block.startRel, block.endRel);
            const cuts = [];
            if (fireEnd > block.startRel) {
                cuts.push({
                    tStart: block.startRel, tEnd: fireEnd, type: 'FIRE',
                    attackerId: block.fraggerId, targetId: block.killedId,
                    fatalShot: block.fatalShot,
                });
            }
            if (block.endRel > fireEnd) {
                cuts.push({
                    tStart: fireEnd, tEnd: block.endRel, type: 'IMPACT',
                    attackerId: block.fraggerId, targetId: block.killedId,
                    fatalShot: block.fatalShot,
                });
            }
            return cuts;
        }

        return [{
            tStart: block.startRel, tEnd: block.endRel, type: 'KILL',
            attackerId: block.fraggerId, targetId: block.killedId,
            oneSidedInvalid: !block.fraggerValid ? 'attacker' : (!block.killedValid ? 'target' : null),
            sideSign: computeSideSignAt(block.fragRel, block.fraggerId, block.killedId),
        }];
    }

    // ---- 補助: ペアの水平オフセット方向(sideSign)を決定的に求める ----
    // ペア中点から見てマップ中心(0,0)側になる方を選ぶ。
    function computeSideSignAt(relTime, aId, bId) {
        const idx = tickIndexAtOrBefore(ticks, relTime + T0);
        const av = vehicleIn(ticks[idx], aId);
        const bv = vehicleIn(ticks[idx], bId);
        if (!av || !bv) return 1;
        const dx = bv.x - av.x;
        const dy = bv.y - av.y;
        const midX = (av.x + bv.x) / 2;
        const midY = (av.y + bv.y) / 2;
        // 軸に垂直なベクトル(法線)
        const nx = -dy;
        const ny = dx;
        // 中点→マップ中心(0,0)のベクトルとの内積の符号
        const toCenterX = -midX;
        const toCenterY = -midY;
        const d = nx * toCenterX + ny * toCenterY;
        return d >= 0 ? 1 : -1;
    }

    // TORPEDO用: 魚雷群の発射点平均(C起点)→被害艦 の軸を基準にsideSignを決める
    // （攻撃艦=魚雷発射艦の"現在位置"は長距離航走後には無関係になるため使わない）。
    function computeTorpedoSideSignAt(relTime, torpedoIds, targetId) {
        const idx = tickIndexAtOrBefore(ticks, relTime + T0);
        const tv = vehicleIn(ticks[idx], targetId);
        if (!tv || torpedoIds.length === 0) return 1;
        let ox = 0;
        let oy = 0;
        for (const id of torpedoIds) {
            const origin = torpedoOriginById.get(id);
            if (!origin) continue;
            ox += origin[0];
            oy += origin[1];
        }
        ox /= torpedoIds.length;
        oy /= torpedoIds.length;
        const dx = tv.x - ox;
        const dy = tv.y - oy;
        const midX = (tv.x + ox) / 2;
        const midY = (tv.y + oy) / 2;
        const nx = -dy;
        const ny = dx;
        const d = nx * (-midX) + ny * (-midY);
        return d >= 0 ? 1 : -1;
    }

    function averageTorpedoOrigin(torpedoIds) {
        if (torpedoIds.length === 0) return null;
        let ox = 0;
        let oy = 0;
        let n = 0;
        for (const id of torpedoIds) {
            const origin = torpedoOriginById.get(id);
            if (!origin) continue;
            ox += origin[0];
            oy += origin[1];
            n++;
        }
        return n > 0 ? { x: ox / n, y: oy / n } : null;
    }

    // ---- Step 4: 隙間埋め（スコアリング） ----

    function shipHpRatioAt(relTime, id) {
        const idx = tickIndexAtOrBefore(ticks, relTime + T0);
        const v = vehicleIn(ticks[idx], id);
        if (!v) return 1;
        const maxHp = maxHealthById.get(id) || 1;
        return clampNum(v.hp / maxHp, 0, 1);
    }

    // 時刻t(経過秒)における候補ペアのうち最高スコアのものを返す。無ければnull。
    function scorePairsAt(relTime, prevPairKey) {
        const tAbs = relTime + T0;
        const windowEndAbs = tAbs + CINEMATIC_ENGAGE_WINDOW_SECONDS;
        const idx = tickIndexAtOrBefore(ticks, tAbs);
        const tick = ticks[idx];

        const pairs = new Map(); // key -> entry

        // 砲弾: 窓内で飛翔中/着弾する弾（tickT <= windowEndAbs かつ impactT >= tAbs、
        // すなわち「まだ着弾していない、またはこれから発射される」弾）
        for (const se of shotEvents) {
            if (se.targetId === null) continue;
            if (se.tickT > windowEndAbs) break; // shotEventsはtickT昇順
            if (se.impactT < tAbs) continue; // 既に着弾済み
            const key = `${se.ownerId}|${se.targetId}`;
            let entry = pairs.get(key);
            if (!entry) {
                entry = {
                    attackerId: se.ownerId, targetId: se.targetId,
                    shellScore: 0, torpedoBonus: 0, torpedoIds: [],
                    firstEventTime: se.tickT,
                };
                pairs.set(key, entry);
            }
            entry.shellScore = Math.min(CINEMATIC_SCORE_PER_SHELL_CAP, entry.shellScore + CINEMATIC_SCORE_PER_SHELL);
            entry.firstEventTime = Math.min(entry.firstEventTime, se.tickT);
        }

        // 魚雷脅威: 現在時刻が [tCA - LOOKAHEAD, tCA] の範囲にあるものだけ計上
        for (const th of torpedoThreats) {
            if (tAbs > th.tCA || tAbs < th.tCA - CINEMATIC_TORPEDO_LOOKAHEAD_SECONDS) continue;
            const key = `${th.ownerId}|${th.targetId}`;
            let entry = pairs.get(key);
            if (!entry) {
                entry = {
                    attackerId: th.ownerId, targetId: th.targetId,
                    shellScore: 0, torpedoBonus: 0, torpedoIds: [],
                    firstEventTime: th.detectionT,
                };
                pairs.set(key, entry);
            }
            entry.torpedoBonus = Math.max(entry.torpedoBonus, CINEMATIC_SCORE_TORPEDO_THREAT);
            entry.torpedoIds.push(th.shotId);
            entry.firstEventTime = Math.min(entry.firstEventTime, th.detectionT);
        }

        let best = null;
        for (const entry of pairs.values()) {
            const attackerV = vehicleIn(tick, entry.attackerId);
            const targetV = vehicleIn(tick, entry.targetId);
            // 両方無効なら候補から除外（片方無効は単独framingで採用可なので残す）
            if (!isValidSubject(attackerV) && !isValidSubject(targetV)) continue;

            const hpRatio = shipHpRatioAt(relTime, entry.targetId);
            let score = entry.shellScore + entry.torpedoBonus + CINEMATIC_SCORE_LOW_HP_MAX * (1 - hpRatio);
            const key = `${entry.attackerId}|${entry.targetId}`;
            if (key === prevPairKey) score -= CINEMATIC_SCORE_REPEAT_PENALTY;
            entry.key = key;
            entry.score = score;
            entry.type = entry.torpedoBonus > entry.shellScore ? 'TORPEDO' : 'ENGAGEMENT';
            entry.oneSidedInvalid = !isValidSubject(attackerV) ? 'attacker' : (!isValidSubject(targetV) ? 'target' : null);
            // TORPEDO型は魚雷群+被害艦(target)の構図が本体で、攻撃艦(魚雷発射艦)の現在位置は
            // 単独framingの基準にできない（長距離航走後は無関係な位置にいるため）。
            // よってtargetが無効ならこのペアは候補にしない
            if (entry.type === 'TORPEDO' && !isValidSubject(targetV)) continue;

            if (score <= 0) continue;
            if (!best
                || score > best.score
                || (score === best.score && entry.firstEventTime < best.firstEventTime)
                || (score === best.score && entry.firstEventTime === best.firstEventTime && entry.attackerId < best.attackerId)
            ) {
                best = entry;
            }
        }
        return best;
    }

    // アクションショットの終了時刻を求める: 選ばれたペアの活動（飛翔中の砲弾＋接近中の
    // 魚雷脅威）が続く限り伸ばし、STALE_SECONDS途切れたら終了。MAXでいったん打ち切るが、
    // IMPACT_GRACE_SECONDS以内に着弾が来るならHARD_MAXまで延長する。
    function computeActionShotEnd(cursor, gapEnd, pair) {
        const cursorAbs = cursor + T0;
        const intervals = [];
        for (const se of shotEvents) {
            if (se.ownerId !== pair.attackerId || se.targetId !== pair.targetId) continue;
            if (se.impactT < cursorAbs - 0.001) continue;
            if (se.tickT - T0 > cursor + CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS) continue;
            intervals.push([Math.max(se.tickT - T0, cursor), se.impactT - T0]);
        }
        for (const th of torpedoThreats) {
            if (th.ownerId !== pair.attackerId || th.targetId !== pair.targetId) continue;
            const winStartRel = th.tCA - CINEMATIC_TORPEDO_LOOKAHEAD_SECONDS - T0;
            const winEndRel = th.tCA - T0;
            if (winEndRel < cursor - 0.001) continue;
            if (winStartRel > cursor + CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS) continue;
            intervals.push([Math.max(winStartRel, cursor), winEndRel]);
        }
        intervals.sort((a, b) => a[0] - b[0]);

        let curEnd = cursor;
        for (const [s, e] of intervals) {
            if (s > curEnd + CINEMATIC_STALE_SECONDS) break;
            curEnd = Math.max(curEnd, e);
        }

        const maxCutoff = cursor + CINEMATIC_ACTION_SHOT_MAX_SECONDS;
        let end;
        if (curEnd <= maxCutoff) {
            end = curEnd;
        } else {
            // 着弾直前カット禁止: MAX時点からIMPACT_GRACE秒以内に着弾があれば
            // その1秒後まで延長する(HARD_MAXが上限)
            const nextImpact = intervals
                .map(([, e]) => e)
                .filter((e) => e >= maxCutoff && e <= maxCutoff + CINEMATIC_IMPACT_GRACE_SECONDS)
                .sort((a, b) => a - b)[0];
            end = nextImpact !== undefined
                ? Math.min(nextImpact + 1, cursor + CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS)
                : maxCutoff;
        }
        end = Math.max(end, cursor + CINEMATIC_ACTION_SHOT_MIN_SECONDS);

        // 被写体の無効化を優先: 区間中に主被写体のどちらかが無効化したらそこで打ち切る
        // （着弾直前カット禁止ルールより優先。ただし最短尺は下回らせない）
        for (let t = cursor; t < end; t += 1) {
            const idx = tickIndexAtOrBefore(ticks, t + T0);
            const bv = vehicleIn(ticks[idx], pair.targetId);
            let stillOk;
            if (pair.type === 'TORPEDO') {
                // TORPEDO型は被害艦(target)の有効性のみで判定する（攻撃艦=魚雷発射艦の
                // 現在位置は構図に使わないため無効化してもカットの継続には影響しない）
                stillOk = isValidSubject(bv);
            } else {
                const av = vehicleIn(ticks[idx], pair.attackerId);
                stillOk = isValidSubject(av) || isValidSubject(bv); // 片方有効なら単独framingで継続可
            }
            if (!stillOk && t > cursor + CINEMATIC_ACTION_SHOT_MIN_SECONDS) {
                end = t;
                break;
            }
        }

        return Math.min(end, gapEnd);
    }

    function finalTorpedoIds(cursor, end, pair) {
        if (pair.type !== 'TORPEDO') return [];
        const ids = new Set();
        for (const th of torpedoThreats) {
            if (th.ownerId !== pair.attackerId || th.targetId !== pair.targetId) continue;
            const winStartRel = th.tCA - CINEMATIC_TORPEDO_LOOKAHEAD_SECONDS - T0;
            const winEndRel = th.tCA - T0;
            if (winEndRel < cursor || winStartRel > end) continue;
            ids.add(th.shotId);
        }
        return Array.from(ids);
    }

    // gapStart(経過秒) から gapEnd(経過秒) までを埋める。wasAction/prevPairKeyは
    // 直前カット末尾の状態（交互リズム・同一ペアペナルティの継続用）。
    function fillGap(cuts, gapStart, gapEnd, wasAction, prevPairKey) {
        let cursor = gapStart;
        const EPS = 1e-6;
        while (cursor < gapEnd - EPS) {
            const remaining = gapEnd - cursor;
            const candidate = scorePairsAt(cursor, prevPairKey);
            let useAction = false;
            if (candidate) {
                if (!wasAction) useAction = true;
                else if (candidate.score >= CINEMATIC_DIRECT_CUT_MIN_SCORE) useAction = true;
            }

            if (useAction) {
                const minDur = CINEMATIC_ACTION_SHOT_MIN_SECONDS;
                const naturalEnd = computeActionShotEnd(cursor, gapEnd, candidate);
                const maxPossible = Math.min(gapEnd, cursor + CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS);
                let end = Math.min(naturalEnd, maxPossible);

                if (remaining <= CINEMATIC_ACTION_SHOT_HARD_MAX_SECONDS && (gapEnd - end) < minDur) {
                    // 端数がmin未満になるならこのショットで隙間全体を吸収する
                    end = gapEnd;
                }
                if (end - cursor < minDur) {
                    if (cuts.length > 0) {
                        // 直前ショットへ延長吸収
                        cuts[cuts.length - 1].tEnd = gapEnd;
                        cursor = gapEnd;
                        break;
                    }
                    end = Math.min(gapEnd, cursor + minDur);
                }

                const torpedoIds = finalTorpedoIds(cursor, end, candidate);
                const cut = {
                    tStart: cursor, tEnd: end,
                    type: candidate.type,
                    attackerId: candidate.attackerId,
                    targetId: candidate.targetId,
                    oneSidedInvalid: candidate.oneSidedInvalid,
                    torpedoShotIds: torpedoIds,
                };
                if (candidate.type === 'TORPEDO') {
                    // 魚雷の回り込み角の符号は「魚雷群の発射点(C)→被害艦(target)」の軸を
                    // 基準にする（attackerId=魚雷発射艦の"現在位置"は、魚雷が長距離を
                    // 走った後では無関係な位置にいることがあるため使わない）
                    cut.sideSign = computeTorpedoSideSignAt(cursor, torpedoIds, candidate.targetId);
                    // カメラ実行部(cinematicCamera.js)向けのフォールバック重心:
                    // ショット開始/終了間際で魚雷が検出tick外(=activeEvents非対象)の
                    // 瞬間でもカメラが安定するよう、発射点の平均を静的な代替値として渡す
                    cut.torpedoRefOrigin = averageTorpedoOrigin(torpedoIds);
                } else {
                    cut.sideSign = computeSideSignAt(cursor, candidate.attackerId, candidate.targetId);
                }
                cuts.push(cut);
                cursor = end;
                wasAction = true;
                prevPairKey = candidate.key;
            } else {
                const minDur = CINEMATIC_ESTABLISHING_MIN_SECONDS;
                let end = Math.min(gapEnd, cursor + CINEMATIC_ESTABLISHING_MAX_SECONDS);
                if ((gapEnd - end) > 0 && (gapEnd - end) < minDur) {
                    end = gapEnd; // 端数吸収
                }
                if (end - cursor < minDur) {
                    if (cuts.length > 0) {
                        cuts[cuts.length - 1].tEnd = gapEnd;
                        cursor = gapEnd;
                        break;
                    }
                    end = Math.min(gapEnd, cursor + minDur);
                }
                cuts.push({ tStart: cursor, tEnd: end, type: 'ESTABLISHING' });
                cursor = end;
                wasAction = false;
            }
        }
        return { wasAction, prevPairKey };
    }

    // ---- Step 5: KILLブロックの間を隙間埋めしながら全体を組み立てる ----
    const cuts = [];
    let cursor = 0;
    let wasAction = false;
    let prevPairKey = null;

    for (const block of killBlocks) {
        const blockCuts = killBlockToCuts(block);
        if (blockCuts.length === 0) {
            // 両方無効でこのfragのピン留め自体をスキップした場合も、区間の欠落を
            // 防ぐため通常の隙間埋め対象としてendRelまでまとめて埋める
            if (block.endRel > cursor + EPS_GAP()) {
                ({ wasAction, prevPairKey } = fillGap(cuts, cursor, block.endRel, wasAction, prevPairKey));
            }
            cursor = Math.max(cursor, block.endRel);
            continue;
        }
        if (block.startRel > cursor + EPS_GAP()) {
            ({ wasAction, prevPairKey } = fillGap(cuts, cursor, block.startRel, wasAction, prevPairKey));
        }
        for (const c of blockCuts) {
            if (c.tEnd > c.tStart) cuts.push(c);
        }
        wasAction = true; // KILLの直後は俯瞰を挟むリズムに戻す
        prevPairKey = `${block.fraggerId}|${block.killedId}`;
        cursor = Math.max(cursor, block.endRel);
    }
    if (cursor < duration - 1e-6) {
        fillGap(cuts, cursor, duration, wasAction, prevPairKey);
    }

    function EPS_GAP() { return 1e-6; }

    // 保険: 万一まったくカットが作られなかった場合(全区間が極小フラグメント等)は
    // 全時間を覆うESTABLISHING 1本にフォールバックする
    if (cuts.length === 0) {
        return [{ tStart: 0, tEnd: duration, type: 'ESTABLISHING' }];
    }

    // 最終カットの終端を必ずdurationへ一致させる（浮動小数の丸め対策）
    cuts[cuts.length - 1].tEnd = duration;
    cuts[0].tStart = 0;

    return cuts;
}
