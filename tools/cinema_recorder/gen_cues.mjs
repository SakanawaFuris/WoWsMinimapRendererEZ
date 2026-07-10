// cinema_recorder Step3: EDL+タイムラインJSONから演出キューJSON(テロップ・ロゴの時刻表)を生成する。
//
// キューは「いつ・何を・誰の情報で表示するか」だけを持ち、見た目(フォント・座標・アニメーション)は
// 合成側(compose.py)が担当する。戦場の絆の演出仕様(ふりすのジェミニ調査待ち)が届いたら、
// kindの追加・CUE_CONFIGの調整で反映する。スキーマは3D_VIEWER_PLAN.md セクション8.5。
//
// kind初期セット:
//   logo_intro  : 冒頭ロゴ(マップ名・バージョン・視点プレイヤー)
//   cut_title   : 非ESTABLISHINGカット開始時の小テロップ(カット種別と被写体)
//   kill_banner : 撃沈発生時の帯テロップ(加害/被害のプレイヤー名・艦名)
//   result      : 終了リザルト(スコア・キルリスト)
//
// Usage:
//   node tools/cinema_recorder/gen_cues.mjs <edl.json> <timeline.json> [-o out_cues.json]

import fs from 'node:fs';
import path from 'node:path';

export const CUE_CONFIG = {
    logoSeconds: 5,        // 冒頭ロゴの表示秒数
    cutTitleSeconds: 4,    // カットテロップの表示秒数(カット尺より長ければ切り詰め)
    killBannerSeconds: 6,  // キル帯の表示秒数
    resultSeconds: 8,      // 終了リザルトの表示秒数
};

// relation規約(実データで確認済み): -1=視点プレイヤー自身, 0=味方, 1=敵
const RELATION_SELF = -1;

// death_typeはリプレイ生データの整数コードをそのまま通す(表示名の対応表は
// 実データで確認できたものだけ。未知コードは合成側でジェネリック表示にする)
// TODO: rendererパッケージのdeath_type定義と突き合わせて拡充する
const DEATH_TYPE_LABELS = {
    3: 'artillery', // 実データで主砲撃沈がコード3であることを確認済みのつもりだが要再確認
};

function round2(v) {
    return Math.round(v * 100) / 100;
}

function playerLookup(meta) {
    const byVehicleId = new Map();
    for (const p of meta.players) {
        byVehicleId.set(p.ship_id, {
            playerId: p.player_id,
            name: p.name,
            // ship_nameは2026-07-09以降のtimeline_export.py出力にのみ存在する。
            // 無い場合はnull(合成側はspeciesで代替表示)
            shipName: p.ship_name ?? null,
            species: p.species,
            relation: p.relation,
            teamId: p.team_id,
            isSelf: p.relation === RELATION_SELF,
        });
    }
    return byVehicleId;
}

function subjectData(byVehicleId, vehicleId) {
    if (vehicleId == null) return null;
    return byVehicleId.get(vehicleId) || null;
}

export function buildCues(edl, timelineData, { config = CUE_CONFIG } = {}) {
    const meta = timelineData.meta;
    const ticks = timelineData.ticks.slice().sort((a, b) => a.t - b.t);
    const minT = ticks.length ? ticks[0].t : 0;
    const duration = edl.source.durationSeconds;
    const byVehicleId = playerLookup(meta);
    const owner = [...byVehicleId.values()].find((p) => p.isSelf) || null;

    const cues = [];

    // 1) 冒頭ロゴ
    cues.push({
        t: 0,
        tEnd: Math.min(config.logoSeconds, duration),
        kind: 'logo_intro',
        cutIndex: 0,
        data: {
            map: meta.map,
            gameVersion: meta.game_version,
            owner,
        },
    });

    // 2) カットテロップ(非ESTABLISHING)
    for (const cut of edl.cuts) {
        if (cut.type === 'ESTABLISHING') continue;
        cues.push({
            t: cut.tStart,
            tEnd: round2(Math.min(cut.tStart + config.cutTitleSeconds, cut.tEnd)),
            kind: 'cut_title',
            cutIndex: cut.index,
            data: {
                cutType: cut.type,
                attacker: subjectData(byVehicleId, cut.attackerId),
                target: subjectData(byVehicleId, cut.targetId),
            },
        });
    }

    // 3) キル帯: 実際のfrag発生時刻に出す(KILLカットはリード/余韻込みなのでカット開始とは別物)
    for (const tick of ticks) {
        for (const frag of tick.frags) {
            const t = round2(tick.t - minT);
            // このfragを担当しているKILL系カットを対応付ける(演出上の紐付け用、無くてもよい)
            const cut = edl.cuts.find((c) => ['KILL', 'FIRE', 'IMPACT'].includes(c.type)
                && c.attackerId === frag.fragger_id && c.targetId === frag.killed_id
                && t >= c.tStart - 30 && t <= c.tEnd + 30);
            cues.push({
                t,
                tEnd: round2(Math.min(t + config.killBannerSeconds, duration)),
                kind: 'kill_banner',
                cutIndex: cut ? cut.index : null,
                data: {
                    attacker: subjectData(byVehicleId, frag.fragger_id),
                    target: subjectData(byVehicleId, frag.killed_id),
                    deathType: frag.death_type,
                    deathTypeLabel: DEATH_TYPE_LABELS[frag.death_type] || null,
                },
            });
        }
    }

    // 4) 終了リザルト
    const lastTick = ticks[ticks.length - 1] || { score: {}, frags: [] };
    const killCounts = {};
    for (const tick of ticks) {
        for (const frag of tick.frags) {
            const p = subjectData(byVehicleId, frag.fragger_id);
            if (p) killCounts[p.name] = (killCounts[p.name] || 0) + 1;
        }
    }
    cues.push({
        t: round2(Math.max(0, duration - config.resultSeconds)),
        tEnd: round2(duration),
        kind: 'result',
        cutIndex: edl.cuts.length ? edl.cuts[edl.cuts.length - 1].index : null,
        data: {
            score: lastTick.score,
            ownerTeamId: owner ? owner.teamId : null,
            killCounts,
        },
    });

    cues.sort((a, b) => a.t - b.t || (a.kind < b.kind ? -1 : 1));

    return {
        version: 1,
        generatedAt: new Date().toISOString(),
        source: edl.source,
        config,
        cues,
    };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
    const argv = process.argv.slice(2);
    let out = null;
    const positional = [];
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '-o' || argv[i] === '--out') out = argv[++i];
        else positional.push(argv[i]);
    }
    if (positional.length !== 2) {
        console.error('Usage: node tools/cinema_recorder/gen_cues.mjs <edl.json> <timeline.json> [-o out_cues.json]');
        process.exit(1);
    }
    const edl = JSON.parse(fs.readFileSync(positional[0], 'utf8'));
    const timelineData = JSON.parse(fs.readFileSync(positional[1], 'utf8'));
    const result = buildCues(edl, timelineData);
    const outPath = out || positional[0].replace(/(_edl)?\.json$/, '') + '_cues.json';
    fs.writeFileSync(outPath, JSON.stringify(result, null, 1));
    const counts = {};
    for (const c of result.cues) counts[c.kind] = (counts[c.kind] || 0) + 1;
    console.log(`cues written: ${outPath}`);
    console.log(`cues=${result.cues.length} kinds=${JSON.stringify(counts)}`);
}
