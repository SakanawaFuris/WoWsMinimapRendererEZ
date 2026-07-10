// cinema_recorder Step1: タイムラインJSONからEDL(カット表+カメラpose)JSONを書き出すCLI。
//
// シネマティックカメラ(cinematicPlanner.js/cinematicCamera.js、3Dビューアで承認済み)を
// そのまま流用し、出力先を「実クライアント録画パイプライン」向けの中間表現に変える。
// 3D_VIEWER_PLAN.md セクション8参照。
//
// Usage:
//   node tools/cinema_recorder/export_edl.mjs <timeline.json> [-o out_edl.json] [--sample-interval N]
//
// 座標系:
//   EDLはワールド座標が正。シーン座標(sceneX=worldX, sceneY=高さ, sceneZ=-worldY)からの
//   逆変換はここで行う: worldX=scene.x, worldY=-scene.z, height=scene.y
//   出力poseは {x, y, h} (x,y=水平ワールド座標、h=海面からの高さm)。
//
// 各カットの代表pose:
//   スナップショットは静止カメラなので、被写体がカット尺の間ずっとフレームに残るよう
//   カット中間時刻(tMid)の構図を代表poseとする(=行動が起きる場所へ先回りして待ち構える)。
//   ジャンプ先の再生時刻はカット開始(tStart)。開始時刻の構図(poseStart)と1秒刻みの
//   カメラパス(posesSampled)も参考情報として同梱する(将来のカメラパス補間・検証用)。
//
// 制約:
//   Node環境ではminimap.pngの高さ場(TerrainHeightField)が使えない(canvas非依存の設計のため
//   heightSampler未指定)。そのため島遮蔽の回避(raiseUntilClear)は適用されない。
//   実クライアントでの島被りが問題になった場合はPNGデコーダ導入で対応する(セクション8 TODO)。

import fs from 'node:fs';
import path from 'node:path';
import { Timeline } from '../../static/js/viewer3d/playback.js';
import { buildCutList } from '../../static/js/viewer3d/cinematicPlanner.js';
import { computeRawPose } from '../../static/js/viewer3d/cinematicCamera.js';
import { CAMERA_FOV_DEG } from '../../static/js/viewer3d/constants.js';

const EDL_VERSION = 1;

function parseArgs(argv) {
    const args = { sampleInterval: 1.0, out: null, input: null };
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-o' || a === '--out') args.out = argv[++i];
        else if (a === '--sample-interval') args.sampleInterval = parseFloat(argv[++i]);
        else if (!args.input) args.input = a;
        else throw new Error(`unknown argument: ${a}`);
    }
    if (!args.input) {
        console.error('Usage: node tools/cinema_recorder/export_edl.mjs <timeline.json> [-o out_edl.json] [--sample-interval N]');
        process.exit(1);
    }
    return args;
}

function sceneToWorld(p) {
    return { x: round2(p.x), y: round2(-p.z), h: round2(p.y) };
}

function round2(v) {
    return Math.round(v * 100) / 100;
}

// 指定時刻のraw pose(スムージングなし)をワールド座標で返す
function poseAt(timeline, cut, t) {
    const sampled = timeline.sample(t);
    const events = timeline.activeEvents(t);
    const pose = computeRawPose(cut, sampled.vehicles, events);
    return { position: sceneToWorld(pose.position), target: sceneToWorld(pose.target) };
}

export function buildEdl(timelineData, { sampleInterval = 1.0, sourceFile = null } = {}) {
    const timeline = new Timeline(timelineData);
    const cuts = buildCutList(timeline);

    const edlCuts = cuts.map((cut, index) => {
        const tMid = (cut.tStart + cut.tEnd) / 2;
        const poseStart = poseAt(timeline, cut, cut.tStart);
        const poseMid = poseAt(timeline, cut, tMid);

        const posesSampled = [];
        for (let t = cut.tStart; t <= cut.tEnd + 1e-9; t += sampleInterval) {
            const tt = Math.min(t, cut.tEnd);
            const p = poseAt(timeline, cut, tt);
            posesSampled.push({ t: round2(tt), ...p });
            if (tt >= cut.tEnd) break;
        }

        return {
            index,
            tStart: round2(cut.tStart),
            tEnd: round2(cut.tEnd),
            type: cut.type,
            attackerId: cut.attackerId ?? null,
            targetId: cut.targetId ?? null,
            oneSidedInvalid: cut.oneSidedInvalid ?? null,
            torpedoShotIds: cut.torpedoShotIds ?? null,
            // 静止カメラの代表pose(中間時刻の構図)。ジャンプ先の再生時刻はtStart
            pose: poseMid,
            poseStart,
            posesSampled,
        };
    });

    return {
        version: EDL_VERSION,
        generatedAt: new Date().toISOString(),
        source: {
            timelineFile: sourceFile,
            map: timeline.meta.map,
            gameVersion: timeline.meta.game_version,
            durationSeconds: round2(timeline.duration),
            // timeline tick 't'の最小値。クライアントのリプレイ内時刻との対応付けは
            // 「経過秒 = t - tickMinT」を基準にする(実機検証で確認する項目)
            tickMinT: timeline.minT,
            ownerId: timeline.meta.owner_id,
        },
        camera: {
            fovDeg: CAMERA_FOV_DEG, // 3Dビューアの垂直FOV。クライアント側FOVとの対応は実機検証
            coordSpace: 'world',    // x,y=水平ワールド座標(リプレイ生パケット準拠), h=高さm
            occlusionAvoidance: false, // Node環境では島遮蔽回避なし(ヘッダコメント参照)
        },
        cuts: edlCuts,
    };
}

// CLIとして直接実行された場合のみ動く(gen_snapshots.mjs等からのimport時は動かない)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
    const args = parseArgs(process.argv);
    const data = JSON.parse(fs.readFileSync(args.input, 'utf8'));
    const edl = buildEdl(data, { sampleInterval: args.sampleInterval, sourceFile: path.basename(args.input) });
    const outPath = args.out || args.input.replace(/\.json$/, '') + '_edl.json';
    fs.writeFileSync(outPath, JSON.stringify(edl, null, 1));
    const counts = {};
    for (const c of edl.cuts) counts[c.type] = (counts[c.type] || 0) + 1;
    console.log(`EDL written: ${outPath}`);
    console.log(`cuts=${edl.cuts.length} duration=${edl.source.durationSeconds}s types=${JSON.stringify(counts)}`);
}
