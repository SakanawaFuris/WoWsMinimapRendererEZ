// Phase 3: canvas.captureStream + MediaRecorder による動画録画（MP4優先・WebMフォールバック。
// 優先順位はconstants.jsのRECORDING_MIME_CANDIDATES参照）。
// MediaRecorderはリアルタイムキャプチャ（再生した実時間だけ録画にかかる）であり、
// バックグラウンドタブではrAFが止まるため録画も止まる点に注意（UI側で注記する）。
// THREE.js非依存（2D canvasでも同じAPIで動くため、WebGL不可環境でも配線検証できる）。
import {
    RECORDING_FPS,
    RECORDING_MIME_CANDIDATES,
    RECORDING_TIMESLICE_MS,
} from './constants.js';

// mp4(H.264)→webm(vp9→vp8→無指定)の順で、このブラウザが録画できるMIMEタイプを返す
// （非対応ならnull）
export function pickSupportedMimeType(candidates = RECORDING_MIME_CANDIDATES) {
    if (typeof MediaRecorder === 'undefined' ||
        typeof MediaRecorder.isTypeSupported !== 'function') {
        return null;
    }
    for (const type of candidates) {
        if (MediaRecorder.isTypeSupported(type)) return type;
    }
    return null;
}

// 選択されたMIMEタイプに対応するファイル拡張子（ダウンロードファイル名用）
export function fileExtensionForMimeType(mimeType) {
    return mimeType && mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
}

export function isRecordingSupported() {
    return typeof HTMLCanvasElement !== 'undefined' &&
        typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
        pickSupportedMimeType() !== null;
}

export class CanvasRecorder {
    constructor(canvas, { fps = RECORDING_FPS, videoBitsPerSecond, mimeType } = {}) {
        this._canvas = canvas;
        this._fps = fps;
        this._videoBitsPerSecond = videoBitsPerSecond;
        this._mimeType = mimeType || pickSupportedMimeType();
        this._recorder = null;
        this._stream = null;
        this._chunks = [];
        this._stopPromise = null;
        if (!this._mimeType) {
            throw new Error('このブラウザは動画録画(MediaRecorder)に対応していません');
        }
    }

    get mimeType() {
        return this._mimeType;
    }

    get recording() {
        return this._recorder !== null && this._recorder.state !== 'inactive';
    }

    start() {
        if (this.recording) throw new Error('すでに録画中です');
        this._stream = this._canvas.captureStream(this._fps);
        this._chunks = [];
        this._recorder = new MediaRecorder(this._stream, {
            mimeType: this._mimeType,
            videoBitsPerSecond: this._videoBitsPerSecond,
        });
        this._recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) this._chunks.push(e.data);
        };
        this._stopPromise = new Promise((resolve, reject) => {
            this._recorder.onstop = () => {
                this._releaseStream();
                resolve(new Blob(this._chunks, { type: this._mimeType }));
            };
            this._recorder.onerror = (e) => {
                this._releaseStream();
                reject(e.error || new Error('録画中にエラーが発生しました'));
            };
        });
        // timeslice指定で録画中も定期的にチャンク化する（長尺録画で停止時に
        // 一括生成するより安全なため）
        this._recorder.start(RECORDING_TIMESLICE_MS);
    }

    // 録画を停止し、完成した動画(MP4またはWebM)のBlobを返す
    stop() {
        if (!this._recorder) return Promise.reject(new Error('録画が開始されていません'));
        if (this.recording) this._recorder.stop();
        return this._stopPromise;
    }

    // Blobを不要とする破棄（「別のリプレイを読む」等での後片付け用）
    abort() {
        if (this.recording) {
            // onstopでのresolveは走るが、呼び出し側がPromiseを待たなければ捨てられる
            this._recorder.stop();
        }
        this._releaseStream();
        this._chunks = [];
    }

    _releaseStream() {
        if (this._stream) {
            for (const track of this._stream.getTracks()) track.stop();
            this._stream = null;
        }
    }
}
