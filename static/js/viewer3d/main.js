import * as THREE from '../vendor/three/three.module.min.js';
import { OrbitControls } from '../vendor/three/examples/jsm/controls/OrbitControls.js';
import { buildTerrain } from './terrain.js';
import { createShipMesh, updateShipTransform, updateShipScale, DEFAULT_DISPLAY_OPTIONS } from './ships.js';
import { Timeline } from './playback.js';
import { EffectsManager } from './effects.js';
import { ActionCameraController } from './actionCamera.js';
import {
    OFFMAP_SENTINEL_X,
    OFFMAP_SENTINEL_Y,
    BACKGROUND_COLOR,
    AMBIENT_LIGHT_INTENSITY,
    SUN_LIGHT_INTENSITY,
    HEMI_LIGHT_INTENSITY,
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

function stopAnimationLoop() {
    if (animationHandle !== null) {
        cancelAnimationFrame(animationHandle);
        animationHandle = null;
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

    const camera = new THREE.PerspectiveCamera(50, width / height, 1, half * 6 + 500);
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
    const actionCamera = new ActionCameraController();
    let cameraMode = 'overview'; // 'overview' | 'action'

    cameraModeBtn.onclick = () => {
        cameraMode = cameraMode === 'overview' ? 'action' : 'overview';
        cameraModeBtn.textContent = cameraMode === 'overview' ? 'カメラ: 固定俯瞰' : 'カメラ: アクション追跡';
        if (cameraMode === 'overview') {
            controls.target.set(0, 0, 0);
        }
    };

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

    function applyFrame(time) {
        const frame = timeline.sample(time);
        for (const v of frame.vehicles) {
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

        effects.update(timeline.activeEvents(time));

        seekBar.value = Math.round(time);
        updateTimeText(time, timeline.duration);
    }

    applyFrame(0);

    let lastTs = null;
    function tick(ts) {
        if (lastTs === null) lastTs = ts;
        const delta = (ts - lastTs) / 1000;
        lastTs = ts;

        if (playback.playing) {
            playback.time = Math.min(timeline.duration, playback.time + delta * playback.speed);
            applyFrame(playback.time);
            if (playback.time >= timeline.duration) {
                playback.playing = false;
                playPauseBtn.textContent = '再生';
            }
        }

        // アクションモードの時だけtargetを強制上書きする（固定俯瞰では
        // ユーザーのOrbitControlsパン操作を尊重し、targetを触らない）
        if (cameraMode === 'action') {
            const camTarget = actionCamera.update(timeline, playback.time, delta, cameraMode);
            controls.target.set(camTarget.x, 0, camTarget.z);
        }

        controls.update();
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
