// cinema_recorder Step2: EDL JSONからWoWSリプレイのスナップショットXML(<リプレイ名>_params)を生成する。
//
// !!! 重要: スナップショットXMLの正確なスキーマは実機未検証 !!!
// 実機でF5を押して生成される実物の *_params を見るまで、タグ名・座標軸・回転表現・時刻単位は
// すべて仮置き。未確定要素は全部このファイル冒頭の SCHEMA_CONFIG に集約してあり、
// 実機検証(tools/cinema_recorder/VERIFY_CHECKLIST.md)の結果を SCHEMA_CONFIG に反映するだけで
// 本番出力できる構造にしている。それまでの出力はドラフト扱い。
//
// Usage:
//   node tools/cinema_recorder/gen_snapshots.mjs <edl.json> [-o out_params.xml] [--pose mid|start]
//     --pose mid   (既定) カット中間時刻の構図を静止カメラとして使う(先回り待ち構え)
//     --pose start カット開始時刻の構図を使う
//
// あわせて <out>.debug.json (クライアント座標系へ変換済みの数値一覧)も出力する。
// 実機検証時に実物XMLと突き合わせるための資料。

import fs from 'node:fs';
import path from 'node:path';

// ============================================================================
// SCHEMA_CONFIG: 実機検証(VERIFY_CHECKLIST.md)の結果をここに反映する。
// 「TODO_VERIFY」が付いた値は全部仮置き。
// ============================================================================
export const SCHEMA_CONFIG = {
    // TODO_VERIFY(V1): 実物 *_params のルート構造。
    // F5一発で作られた実物ファイルの全文をそのままここのコメントに貼り付けること。
    // 仮置き: <params><Snapshots><Snapshot .../>...</Snapshots></params>
    wrapDocument: (entriesXml) =>
        `<params>\n\t<Snapshots>\n${entriesXml}\t</Snapshots>\n</params>\n`,

    // TODO_VERIFY(V2): スナップショット1件の表現(タグ名・属性名・子要素か属性か)。
    // 仮置き: 属性ベース。
    formatEntry: (s) =>
        `\t\t<Snapshot name="${s.name}" time="${s.time}" ` +
        `posX="${s.pos.x}" posY="${s.pos.y}" posZ="${s.pos.z}" ` +
        `yaw="${s.yawDeg}" pitch="${s.pitchDeg}" fov="${s.fovDeg}"/>\n`,

    // TODO_VERIFY(V3): 再生時刻の基準と単位。
    // 仮置き: 「戦闘開始からの経過秒(float)」。実機ではXML内の実測値と
    // クライアント表示時刻を突き合わせて、オフセット(カウントダウン含むか)と単位(秒/ms)を確定する。
    timeFromElapsed: (elapsedSeconds, edlSource) => round2(elapsedSeconds),

    // TODO_VERIFY(V4): ワールド座標→クライアントカメラ座標の軸対応。
    // 仮置き: BigWorld系の慣例 posX=worldX, posY=高さ, posZ=worldY(南北)。
    // 符号反転・軸入替の可能性が高いのはposZ。実機でカメラを既知の艦の真上に置いて確定する。
    worldToClient: (p) => ({ x: p.x, y: p.h, z: p.y }),

    // TODO_VERIFY(V5): 回転の表現。
    // 仮置き: yaw(方位角: 0=北(+worldY), 時計回り, 度)とpitch(俯角: 下向き正, 度)。
    // ラジアン・クォータニオン・注視点直接指定の可能性もある。実物XMLで確定する。
    rotationFromLook: (posWorld, targetWorld) => {
        const dx = targetWorld.x - posWorld.x;
        const dy = targetWorld.y - posWorld.y;
        const dh = targetWorld.h - posWorld.h;
        const horiz = Math.hypot(dx, dy);
        return {
            yawDeg: round2((Math.atan2(dx, dy) * 180) / Math.PI),
            pitchDeg: round2((Math.atan2(-dh, horiz) * 180) / Math.PI),
        };
    },

    // TODO_VERIFY(V6): FOVの意味(垂直か水平か、度かズーム係数か)。
    // 仮置き: 垂直FOV度をそのまま。
    fovFromEdl: (edlCameraFovDeg) => edlCameraFovDeg,
};
// ============================================================================

function round2(v) {
    return Math.round(v * 100) / 100;
}

function parseArgs(argv) {
    const args = { input: null, out: null, poseMode: 'mid' };
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-o' || a === '--out') args.out = argv[++i];
        else if (a === '--pose') args.poseMode = argv[++i];
        else if (!args.input) args.input = a;
        else throw new Error(`unknown argument: ${a}`);
    }
    if (!args.input || !['mid', 'start'].includes(args.poseMode)) {
        console.error('Usage: node tools/cinema_recorder/gen_snapshots.mjs <edl.json> [-o out_params.xml] [--pose mid|start]');
        process.exit(1);
    }
    return args;
}

export function buildSnapshots(edl, { poseMode = 'mid', schema = SCHEMA_CONFIG } = {}) {
    const snapshots = edl.cuts.map((cut) => {
        const pose = poseMode === 'start' ? cut.poseStart : cut.pose;
        const pos = schema.worldToClient(pose.position);
        const rot = schema.rotationFromLook(pose.position, pose.target);
        return {
            name: `cut_${String(cut.index).padStart(3, '0')}_${cut.type}`,
            cutIndex: cut.index,
            time: schema.timeFromElapsed(cut.tStart, edl.source),
            pos: { x: round2(pos.x), y: round2(pos.y), z: round2(pos.z) },
            yawDeg: rot.yawDeg,
            pitchDeg: rot.pitchDeg,
            fovDeg: schema.fovFromEdl(edl.camera.fovDeg),
            // デバッグ用: 変換前のワールド座標も残す(実機突き合わせ用)
            worldPose: pose,
        };
    });
    const entriesXml = snapshots.map((s) => schema.formatEntry(s)).join('');
    return { xml: schema.wrapDocument(entriesXml), snapshots };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
    const args = parseArgs(process.argv);
    const edl = JSON.parse(fs.readFileSync(args.input, 'utf8'));
    if (edl.version !== 1) throw new Error(`unsupported EDL version: ${edl.version}`);
    const { xml, snapshots } = buildSnapshots(edl, { poseMode: args.poseMode });
    const outPath = args.out || args.input.replace(/\.json$/, '') + '_params.xml';
    fs.writeFileSync(outPath, xml);
    fs.writeFileSync(outPath + '.debug.json', JSON.stringify(snapshots, null, 1));
    console.log(`snapshot XML written (DRAFT, schema unverified): ${outPath}`);
    console.log(`snapshots=${snapshots.length} poseMode=${args.poseMode}`);
    console.log('NOTE: SCHEMA_CONFIGのTODO_VERIFYを実機検証で確定するまでクライアントでは読めない想定');
}
