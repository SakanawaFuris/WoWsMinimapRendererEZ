import * as THREE from '../vendor/three/three.module.min.js';
import { OrbitControls } from '../vendor/three/examples/jsm/controls/OrbitControls.js';
import { buildTerrain } from './terrain.js';
import { TerrainHeightField } from './terrainHeightField.js';
import { createShipMesh, updateShipTransform, updateShipScale, DEFAULT_DISPLAY_OPTIONS } from './ships.js';
import { Timeline } from './playback.js';
import { EffectsManager } from './effects.js';
import { buildCutList } from './cinematicPlanner.js';
import { CinematicCameraController, ACTION_CUT_TYPES } from './cinematicCamera.js';
import { CanvasRecorder, isRecordingSupported, fileExtensionForMimeType } from './recorder.js';
import {
    OFFMAP_SENTINEL_X,
    OFFMAP_SENTINEL_Y,
    BACKGROUND_COLOR,
    AMBIENT_LIGHT_INTENSITY,
    SUN_LIGHT_INTENSITY,
    HEMI_LIGHT_INTENSITY,
    CAMERA_FOV_DEG,
} from './constants.js';

const uploadSection = document.getElementById('uploadSection');
const uploadForm = document.getElementById('uploadForm');
const replayFile = document.getElementById('replayFile');
const fileName = document.getElementById('fileName');
const progressSection = document.getElementById('progressSection');
const progressText = document.getElementById('progressText');
const errorSection = document.getElementById('errorSection');
const errorMessage = document.getElementById('errorMessage');
const errorResetBtn = document.getElementById('errorResetBtn');
const webglWarningSection = document.getElementById('webglWarningSection');
const viewerSection = document.getElementById('viewerSection');
const canvasContainer = document.getElementById('canvasContainer');
const playPauseBtn = document.getElementById('playPauseBtn');
const seekBar = document.getElementById('seekBar');
const speedSelect = document.getElementById('speedSelect');
const timeText = document.getElementById('timeText');
const cameraModeBtn = document.getElementById('cameraModeBtn');
const backBtn = document.getElementById('backBtn');
const labelBadgeToggle = document.getElementById('labelBadgeToggle');
const labelPlayerNameToggle = document.getElementById('labelPlayerNameToggle');
const labelShipNameToggle = document.getElementById('labelShipNameToggle');
const hpGaugeToggle = document.getElementById('hpGaugeToggle');
const highlightNormalSpeedToggle = document.getElementById('highlightNormalSpeedToggle');
const recordBtn = document.getElementById('recordBtn');
const recordStartSelect = document.getElementById('recordStartSelect');
const recordQualitySelect = document.getElementById('recordQualitySelect');
const recordStatusText = document.getElementById('recordStatusText');
const recordDownloadLink = document.getElementById('recordDownloadLink');
const recordNote = document.getElementById('recordNote');

function isWebGLAvailable() {
    try {
        const canvas = document.createElement('canvas');
        return !!(
            window.WebGLRenderingContext &&
            (canvas.getContext('webgl') || canvas.getContext('experimental-webgl'))
        );
    } catch (e) {
        return false;
    }
}

if (!isWebGLAvailable()) {
    hideAllSections();
    webglWarningSection.classList.remove('hidden');
} else {
    replayFile.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            fileName.textContent = `選択: ${e.target.files[0].name}`;
        }
    });

    uploadForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        hideAllSections();
        progressSection.classList.remove('hidden');
        progressText.textContent = '処理を開始しています...';

        const formData = new FormData(uploadForm);
        try {
            const response = await fetch('./api/timeline', { method: 'POST', body: formData });
            const data = await response.json();
            if (data.error) {
                showError(data.error);
                return;
            }
            pollTimelineStatus(data.job_id);
        } catch (err) {
            showError('処理中にエラーが発生しました: ' + err.message);
        }
    });

    errorResetBtn.addEventListener('click', resetToUpload);
    backBtn.addEventListener('click', resetToUpload);
}

function pollTimelineStatus(jobId) {
    const interval = setInterval(async () => {
        try {
            const response = await fetch(`./api/timeline/${jobId}`);
            const data = await response.json();

            if (data.status === 'processing') {
                progressText.textContent = 'タイムラインを生成中...';
            } else if (data.status === 'complete') {
                clearInterval(interval);
                progressText.textContent = 'マップ資材を読み込み中...';
                loadTimeline(data.timeline_url);
            } else if (data.status === 'error') {
                clearInterval(interval);
                showError(data.error);
            }
        } catch (err) {
            clearInterval(interval);
            showError('ステータスの取得に失敗しました: ' + err.message);
        }
    }, 500);
}

async function loadTimeline(timelineUrl) {
    try {
        const res = await fetch(timelineUrl);
        const data = await res.json();
        const timeline = new Timeline(data);

        const image = await loadImage(`./api/minimap/${encodeURIComponent(timeline.meta.map)}`);

        hideAllSections();
        viewerSection.classList.remove('hidden');
        initViewer(timeline, image);
    } catch (err) {
        showError('3Dビューアの初期化に失敗しました: ' + err.message);
    }
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`画像の読み込みに失敗しました: ${src}`));
        img.src = src;
    });
}

function hideAllSections() {
    uploadSection.classList.add('hidden');
    progressSection.classList.add('hidden');
    errorSection.classList.add('hidden');
    webglWarningSection.classList.add('hidden');
    viewerSection.classList.add('hidden');
}

function showError(message) {
    hideAllSections();
    errorSection.classList.remove('hidden');
    errorMessage.textContent = message;
}

function resetToUpload() {
    stopAnimationLoop();
    hideAllSections();
    uploadSection.classList.remove('hidden');
    uploadForm.reset();
    fileName.textContent = '';
    seekBar.value = 0;
    playPauseBtn.textContent = '再生';
}

let animationHandle = null;
// initViewer内で確立した録画の後片付け（録画中断・ObjectURL破棄・UIリセット）。
// 「別のリプレイを読む」でビューアを畳む際に呼ぶ
let recordingCleanup = null;

function stopAnimationLoop() {
    if (animationHandle !== null) {
        cancelAnimationFrame(animationHandle);
        animationHandle = null;
    }
    if (recordingCleanup) {
        recordingCleanup();
        recordingCleanup = null;
    }
    if (canvasContainer.firstChild) {
        canvasContainer.innerHTML = '';
    }
}

function initViewer(timeline, minimapImage) {
    const width = canvasContainer.clientWidth;
    const height = canvasContainer.clientHeight;
    const half = timeline.meta.minimap_space_size / 2;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BACKGROUND_COLOR);

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, width / height, 1, half * 6 + 500);
    camera.position.set(0, half * 1.4, half * 1.1);
    camera.lookAt(0, 0, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    canvasContainer.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, 0);
    controls.maxDistance = half * 5;
    controls.update();

    scene.add(new THREE.AmbientLight(0xffffff, AMBIENT_LIGHT_INTENSITY));
    // groundColorに緑(0x0a2a1a)を使うと海面が緑がかって見えるとのフィードバックがあったため、
    // 背景色に近い中立な青系のダークトーンに変更した
    scene.add(new THREE.HemisphereLight(0xbcd7ff, 0x0a1420, HEMI_LIGHT_INTENSITY));
    const sun = new THREE.DirectionalLight(0xffffff, SUN_LIGHT_INTENSITY);
    sun.position.set(half * 0.5, half, half * 0.3);
    scene.add(sun);

    const terrain = buildTerrain(minimapImage, timeline.meta);
    scene.add(terrain);
    // シネマティックカメラの島遮蔽回避(cinematicCamera.js)が見た目のterrain.jsと
    // 同じ高さ計算を参照できるよう、同じTerrainHeightFieldを使う
    const terrainHeightField = new TerrainHeightField(minimapImage, timeline.meta);
    const heightSampler = (x, y) => terrainHeightField.heightAt(x, y);

    const relationById = new Map(timeline.meta.players.map((p) => [p.ship_id, p.relation]));
    const maxHealthById = new Map(timeline.meta.players.map((p) => [p.ship_id, p.max_health || 1]));

    const displayOptions = { ...DEFAULT_DISPLAY_OPTIONS };

    const shipMeshes = new Map();
    for (const player of timeline.meta.players) {
        const mesh = createShipMesh(
            player.species, player.relation, player.name, player.ship_name, displayOptions
        );
        mesh.visible = false;
        scene.add(mesh);
        shipMeshes.set(player.ship_id, mesh);
    }

    function applyDisplayOptions() {
        for (const mesh of shipMeshes.values()) {
            mesh.userData.setDisplayOptions(displayOptions);
        }
    }
    labelBadgeToggle.checked = displayOptions.badge;
    labelPlayerNameToggle.checked = displayOptions.playerName;
    labelShipNameToggle.checked = displayOptions.shipName;
    hpGaugeToggle.checked = displayOptions.hpGauge;
    labelBadgeToggle.onchange = () => {
        displayOptions.badge = labelBadgeToggle.checked;
        applyDisplayOptions();
    };
    labelPlayerNameToggle.onchange = () => {
        displayOptions.playerName = labelPlayerNameToggle.checked;
        applyDisplayOptions();
    };
    labelShipNameToggle.onchange = () => {
        displayOptions.shipName = labelShipNameToggle.checked;
        applyDisplayOptions();
    };
    hpGaugeToggle.onchange = () => {
        displayOptions.hpGauge = hpGaugeToggle.checked;
        applyDisplayOptions();
    };

    const effects = new EffectsManager(scene, relationById);
    // カット表(EDL)はタイムライン読込時に一度だけ決定的に生成する（シークしても再計算不要、
    // 同一リプレイなら常に同一のカメラワークになる）
    const cutList = buildCutList(timeline);
    const cinematicCamera = new CinematicCameraController(cutList, heightSampler);
    let cameraMode = 'overview'; // 'overview' | 'cinematic'

    cameraModeBtn.onclick = () => {
        cameraMode = cameraMode === 'overview' ? 'cinematic' : 'overview';
        cameraModeBtn.textContent = cameraMode === 'overview' ? 'カメラ: 固定俯瞰' : 'カメラ: シネマティック';
        // シネマティック中はOrbitControlsのユーザー入力を無効化する（カメラ位置/向きは
        // cinematicCameraが直接制御するため）。固定俯瞰へ戻す際はユーザー操作を復帰させる
        controls.enabled = cameraMode === 'overview';
        if (cameraMode === 'overview') {
            controls.target.set(0, 0, 0);
        }
    };

    // 「見せ場等速」: シネマティックカメラで倍速以上の再生中、ENGAGEMENT/TORPEDO/KILL/
    // FIRE/IMPACTなどの演出カメラカットに入っている間だけ一時的に等速(1x)へ戻す。
    // 速度選択(speedSelect)自体は変更しない（ユーザーが選んだ巡航速度はそのまま保持し、
    // 演出カット中だけ実際の時間の進みを1xに間引く）。
    let highlightNormalSpeedEnabled = highlightNormalSpeedToggle.checked;
    highlightNormalSpeedToggle.onchange = () => {
        highlightNormalSpeedEnabled = highlightNormalSpeedToggle.checked;
    };

    function effectivePlaybackSpeed() {
        if (cameraMode === 'cinematic' && highlightNormalSpeedEnabled && playback.speed > 1) {
            const cut = cinematicCamera.cutAt(playback.time);
            if (cut && ACTION_CUT_TYPES.has(cut.type)) return 1;
        }
        return playback.speed;
    }

    function handleResize() {
        const w = canvasContainer.clientWidth;
        const h = canvasContainer.clientHeight;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
    }
    window.addEventListener('resize', handleResize);

    seekBar.min = 0;
    seekBar.max = Math.max(1, Math.round(timeline.duration));
    seekBar.value = 0;
    updateTimeText(0, timeline.duration);

    const playback = { playing: false, time: 0, speed: 1 };

    // シーン(メッシュ・エフェクト・UI)を更新し、シネマティックカメラが使う
    // サンプル結果(sampled/events)を返す（同じ時刻を二重にサンプリングしないため）。
    function applyFrame(time) {
        const sampled = timeline.sample(time);
        const events = timeline.activeEvents(time);
        for (const v of sampled.vehicles) {
            const mesh = shipMeshes.get(v.id);
            if (!mesh) continue;
            const offMap = v.x === OFFMAP_SENTINEL_X && v.y === OFFMAP_SENTINEL_Y;
            if (!v.alive || offMap) {
                mesh.visible = false;
                continue;
            }
            mesh.visible = true;
            updateShipTransform(mesh, v.x, v.y, v.yaw);
            updateShipScale(mesh, camera);
            const maxHealth = maxHealthById.get(v.id) || 1;
            mesh.userData.setHealth(v.hp / maxHealth, (v.hp + v.healHp) / maxHealth);
            // 生存中だが未検知の艦は、Timeline.sample()側で最終目撃位置に固定済み
            // （v.x/v.y/v.yawが凍結された値になっている）。ここでは白いゴースト色に
            // 塗り替えるだけでよい（艦体・帯マテリアルのみ。名前/HPバーは常に不透明のまま）
            mesh.userData.setGhostMode(v.isGhost);
        }

        effects.update(events);

        seekBar.value = Math.round(time);
        updateTimeText(time, timeline.duration);

        return { sampled, events };
    }

    applyFrame(0);

    // ---- Phase 3: 録画（WebM書き出し） ----
    // captureStream+MediaRecorderはリアルタイムキャプチャ（recorder.js冒頭コメント参照）。
    // 録画中も再生速度・カメラモード・見せ場等速は既存UIの選択をそのまま尊重する
    // （録画専用の別モードは作らない）
    let recorder = null;
    let recordingWallStart = 0;
    let downloadUrl = null;

    function resetRecordingUi() {
        recordBtn.textContent = '● 録画開始';
        recordBtn.classList.remove('btn-recording');
        recordBtn.disabled = !isRecordingSupported();
        recordStartSelect.disabled = false;
        recordQualitySelect.disabled = false;
        recordStatusText.classList.remove('recording');
    }

    function discardDownloadLink() {
        if (downloadUrl) {
            URL.revokeObjectURL(downloadUrl);
            downloadUrl = null;
        }
        recordDownloadLink.classList.add('hidden');
        recordDownloadLink.removeAttribute('href');
    }

    function startRecording() {
        discardDownloadLink();
        try {
            recorder = new CanvasRecorder(renderer.domElement, {
                videoBitsPerSecond: Number(recordQualitySelect.value),
            });
            recorder.start();
        } catch (err) {
            recorder = null;
            recordStatusText.textContent = '録画を開始できません: ' + err.message;
            return;
        }
        // 「先頭から」選択時、または既に終端にいる場合は先頭へ巻き戻してから録画再生する
        if (recordStartSelect.value === 'start' || playback.time >= timeline.duration) {
            playback.time = 0;
            applyFrame(0);
        }
        recordingWallStart = performance.now();
        playback.playing = true;
        playPauseBtn.textContent = '一時停止';
        recordBtn.textContent = '■ 録画停止';
        recordBtn.classList.add('btn-recording');
        recordStartSelect.disabled = true;
        recordQualitySelect.disabled = true;
        recordStatusText.classList.add('recording');
        recordStatusText.textContent = '● 録画中 0:00';
        // 録画中は「タブを見える状態に保つ」注記を強調表示する
        recordNote.classList.add('recording-active');
    }

    // MediaRecorderの生出力はシーク用の索引を持たず（fragmented MP4）、多くのプレイヤーで
    // シークバーが機能しないため、サーバのffmpegでストリームコピー（無劣化・一瞬）の
    // 詰め直しを行う。失敗しても録画自体は失われないよう呼び出し側でフォールバックする
    async function remuxRecording(blob, ext) {
        const formData = new FormData();
        formData.append('video_file', blob, `recording.${ext}`);
        const res = await fetch('./api/remux', { method: 'POST', body: formData });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.blob();
    }

    async function stopRecording() {
        if (!recorder) return;
        const active = recorder;
        recorder = null;
        recordBtn.disabled = true;
        recordStatusText.classList.remove('recording');
        recordNote.classList.remove('recording-active');
        recordStatusText.textContent = '録画データを書き出し中...';
        try {
            const blob = await active.stop();
            const ext = fileExtensionForMimeType(active.mimeType);
            recordStatusText.textContent = '変換中（シーク用の索引を作成しています）...';
            let finalBlob = blob;
            let remuxed = false;
            try {
                finalBlob = await remuxRecording(blob, ext);
                remuxed = true;
            } catch (err) {
                console.warn('サーバ変換に失敗したため生の録画データで続行します:', err);
            }
            downloadUrl = URL.createObjectURL(finalBlob);
            const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
            recordDownloadLink.href = downloadUrl;
            recordDownloadLink.download = `wows3d_${timeline.meta.map}_${stamp}.${ext}`;
            recordDownloadLink.textContent =
                `${ext === 'mp4' ? 'MP4' : 'WebM'}をダウンロード (${(finalBlob.size / 1024 / 1024).toFixed(1)} MB)`;
            recordDownloadLink.classList.remove('hidden');
            recordStatusText.textContent = remuxed
                ? '録画完了'
                : '録画完了（サーバ変換に失敗したため、プレイヤーによってはシークできません）';
        } catch (err) {
            recordStatusText.textContent = '録画に失敗しました: ' + err.message;
        }
        resetRecordingUi();
    }

    resetRecordingUi();
    discardDownloadLink();
    if (isRecordingSupported()) {
        recordStatusText.textContent = '';
        recordBtn.onclick = () => {
            if (recorder) {
                stopRecording();
            } else {
                startRecording();
            }
        };
    } else {
        recordStatusText.textContent = 'このブラウザは録画(MediaRecorder)に非対応です';
    }

    recordingCleanup = () => {
        if (recorder) {
            recorder.abort();
            recorder = null;
        }
        discardDownloadLink();
        recordStatusText.textContent = '';
        recordNote.classList.remove('recording-active');
        resetRecordingUi();
    };

    let lastTs = null;
    function tick(ts) {
        if (lastTs === null) lastTs = ts;
        const delta = (ts - lastTs) / 1000;
        lastTs = ts;

        if (playback.playing) {
            playback.time = Math.min(timeline.duration, playback.time + delta * effectivePlaybackSpeed());
            if (playback.time >= timeline.duration) {
                playback.playing = false;
                playPauseBtn.textContent = '再生';
                // 終端に達したら録画を自動停止してダウンロードリンクを生成する
                if (recorder) stopRecording();
            }
        }

        if (recorder) {
            recordStatusText.textContent =
                `● 録画中 ${formatTime((performance.now() - recordingWallStart) / 1000)}`;
        }

        // 毎フレーム再サンプルする（一時停止中も静止したposeへ収束させるため）。
        // Timeline.sample()はカーソルキャッシュ済みで同一時刻の再呼び出しは軽量。
        const { sampled, events } = applyFrame(playback.time);

        if (cameraMode === 'cinematic') {
            // シネマティック中はカメラのposition/向きをcinematicCameraが直接制御する。
            // OrbitControls.update()はcamera.lookAt(controls.target)を呼んで向きを
            // 上書きしてしまうため、このモードでは呼ばない（switch時にenabled=falseも設定済み）
            const pose = cinematicCamera.update(playback.time, delta, sampled.vehicles, events);
            camera.position.set(pose.position.x, pose.position.y, pose.position.z);
            camera.lookAt(pose.target.x, pose.target.y, pose.target.z);
        } else {
            controls.update();
        }

        renderer.render(scene, camera);
        animationHandle = requestAnimationFrame(tick);
    }
    animationHandle = requestAnimationFrame(tick);

    playPauseBtn.onclick = () => {
        playback.playing = !playback.playing;
        playPauseBtn.textContent = playback.playing ? '一時停止' : '再生';
    };

    seekBar.oninput = () => {
        playback.time = Number(seekBar.value);
        applyFrame(playback.time);
    };

    speedSelect.onchange = () => {
        playback.speed = Number(speedSelect.value);
    };
}

function updateTimeText(time, duration) {
    timeText.textContent = `${formatTime(time)} / ${formatTime(duration)}`;
}

function formatTime(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
}
