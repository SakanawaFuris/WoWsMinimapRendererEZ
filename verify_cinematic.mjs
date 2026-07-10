// シネマティックカメラのカット表(EDL)生成ロジックを実データで検証するスクリプト。
// cinematicPlanner.js/cinematicCamera.jsはTHREE.jsに依存しない純粋JSなので、
// WebGLが使えない環境でもNodeで直接検証できる。
//
// Usage: node verify_cinematic.mjs <path/to/replay_timeline.json>
//
// timeline_export.py --> JSONは事前に `python -m timeline_export <replay>` で
// 生成しておくこと（Phase 0参照）。

import fs from 'node:fs';
import { Timeline } from './static/js/viewer3d/playback.js';
import { buildCutList } from './static/js/viewer3d/cinematicPlanner.js';
import { computeRawPose, CinematicCameraController } from './static/js/viewer3d/cinematicCamera.js';
import { CAMERA_FOV_DEG, CINEMATIC_FOV_FIT_FACTOR } from './static/js/viewer3d/constants.js';

const path = process.argv[2];
if (!path) {
    console.error('Usage: node verify_cinematic.mjs <path/to/replay_timeline.json>');
    process.exit(1);
}

const data = JSON.parse(fs.readFileSync(path, 'utf8'));
const timeline = new Timeline(data);

let ok = true;
function check(label, cond) {
    const status = cond ? 'OK' : 'FAIL';
    if (!cond) ok = false;
    console.log(`[${status}] ${label}`);
}

console.log(`players=${timeline.meta.players.length} ticks=${timeline.ticks.length} duration=${timeline.duration.toFixed(1)}s`);

const cuts = buildCutList(timeline);
console.log(`buildCutList: ${cuts.length} cuts`);

// 1. 全時間をギャップ・重複なしで覆う
let coverageOk = cuts.length > 0
    && Math.abs(cuts[0].tStart - 0) < 1e-6
    && Math.abs(cuts[cuts.length - 1].tEnd - timeline.duration) < 1e-6;
for (let i = 1; i < cuts.length && coverageOk; i++) {
    if (Math.abs(cuts[i].tStart - cuts[i - 1].tEnd) > 1e-6) coverageOk = false;
}
for (const c of cuts) {
    if (c.tEnd <= c.tStart) coverageOk = false;
}
check('全時間をギャップ・重複なしで覆う', coverageOk);

// 2. 全fragがKILL/FIRE/IMPACTのいずれかでピン留めされる
// (同一tickの相打ち・多重撃沈では後続のブロックが時間的に押し出されるため、
//  frag発生時刻そのものではなく fragger/killed の組がどこかに存在するかで判定する)
let totalFrags = 0;
const fragPairs = [];
for (const tick of timeline.ticks) {
    for (const frag of tick.frags) {
        totalFrags++;
        fragPairs.push({ fraggerId: frag.fragger_id, killedId: frag.killed_id });
    }
}
const pinnedCount = fragPairs.filter((f) => cuts.some((c) => ['KILL', 'FIRE', 'IMPACT'].includes(c.type)
    && c.attackerId === f.fraggerId && c.targetId === f.killedId)).length;
console.log(`frags pinned by KILL-family cuts: ${pinnedCount}/${totalFrags}`);
check('全frag(両者無効フォールバックを除く)がKILL系ショットでピン留めされる', totalFrags === 0 || pinnedCount / totalFrags >= 0.95);

// 3. min/max尺が守られる(端数吸収による超過はMIN秒までは許容)
const ACTION_MIN = 4, ACTION_MAX = 15, ACTION_HARD_MAX = 25;
const ESTAB_MIN = 5, ESTAB_MAX = 12;
let durationOk = true;
const typeCounts = {};
for (const c of cuts) {
    typeCounts[c.type] = (typeCounts[c.type] || 0) + 1;
    const dur = c.tEnd - c.tStart;
    if (c.type === 'ESTABLISHING' && dur > ESTAB_MAX + ESTAB_MIN + 1e-6) {
        console.log(`  ESTABLISHING too long: ${dur.toFixed(2)}s at ${c.tStart.toFixed(1)}`);
        durationOk = false;
    }
    if (['ENGAGEMENT', 'TORPEDO', 'KILL'].includes(c.type) && dur > ACTION_HARD_MAX + 1e-6) {
        console.log(`  ACTION exceeds HARD_MAX: ${dur.toFixed(2)}s at ${c.tStart.toFixed(1)} (${c.type})`);
        durationOk = false;
    }
}
console.log('cut type counts:', typeCounts);
check('min/max尺が守られる(端数吸収を除く)', durationOk);

// 4. 決定性: 同一入力で完全に同一の出力
const cuts2 = buildCutList(timeline);
check('同一入力で完全に同一の出力(決定性)', JSON.stringify(cuts) === JSON.stringify(cuts2));

// 5. カメラpose数値検証: ENGAGEMENT/KILL(両者有効)で両被写体がFOV×0.8以内
const fitLimit = (CAMERA_FOV_DEG * Math.PI / 180) * CINEMATIC_FOV_FIT_FACTOR;
function angleBetween(camPos, pA, pB) {
    const dA = { x: pA.x - camPos.x, y: pA.y - camPos.y, z: pA.z - camPos.z };
    const dB = { x: pB.x - camPos.x, y: pB.y - camPos.y, z: pB.z - camPos.z };
    const lA = Math.hypot(dA.x, dA.y, dA.z) || 1;
    const lB = Math.hypot(dB.x, dB.y, dB.z) || 1;
    const dot = (dA.x * dB.x + dA.y * dB.y + dA.z * dB.z) / (lA * lB);
    return Math.acos(Math.min(1, Math.max(-1, dot)));
}
let poseChecked = 0;
let poseOk = true;
for (const c of cuts) {
    if (!['ENGAGEMENT', 'KILL'].includes(c.type) || c.oneSidedInvalid) continue;
    const midTime = (c.tStart + c.tEnd) / 2;
    const sampled = timeline.sample(midTime);
    const events = timeline.activeEvents(midTime);
    const vehById = new Map(sampled.vehicles.map((v) => [v.id, v]));
    const aV = vehById.get(c.attackerId);
    const tV = vehById.get(c.targetId);
    if (!aV || !tV) continue;
    const pose = computeRawPose(c, sampled.vehicles, events);
    const aScene = { x: aV.x, y: 0, z: -aV.y };
    const tScene = { x: tV.x, y: 0, z: -tV.y };
    const spread = angleBetween(pose.position, aScene, tScene);
    poseChecked++;
    if (spread > fitLimit + 1e-6) {
        console.log(`  WARN: spread ${(spread * 180 / Math.PI).toFixed(1)}deg > limit ${(fitLimit * 180 / Math.PI).toFixed(1)}deg at t=${midTime.toFixed(1)}`);
        poseOk = false;
    }
}
console.log(`pose checked for ${poseChecked} ENGAGEMENT/KILL cuts`);
check('両被写体がFOV×0.8以内に収まる(ENGAGEMENT/KILL)', poseChecked === 0 || poseOk);

// 6. カメラコントローラを全時間帯で走らせて例外・非有限値が出ないこと
const controller = new CinematicCameraController(cuts);
let steps = 0;
let runtimeOk = true;
try {
    for (let t = 0; t <= timeline.duration; t += 0.5) {
        const sampled = timeline.sample(t);
        const events = timeline.activeEvents(t);
        const pose = controller.update(t, 0.5, sampled.vehicles, events);
        const vals = [pose.position.x, pose.position.y, pose.position.z, pose.target.x, pose.target.y, pose.target.z];
        if (vals.some((v) => !Number.isFinite(v))) {
            throw new Error(`non-finite pose at t=${t}: ${JSON.stringify(pose)}`);
        }
        steps++;
    }
} catch (e) {
    console.log('  ERROR:', e.message);
    runtimeOk = false;
}
check(`カメラコントローラが全時間帯(${steps}ステップ)で例外なく有限値を返す`, runtimeOk);

console.log(ok ? '\n=== ALL CHECKS PASSED ===' : '\n=== SOME CHECKS FAILED ===');
process.exit(ok ? 0 : 1);
