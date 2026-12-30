// Encodes the video on this device. MP4 through WebCodecs, or a recording where that is missing.
// `lib` is vendor/mediabunny.min.mjs, loaded ahead of time by app.js.

export async function encode(lib, painter, { height, fps, signal, onprogress }) {
  const { Output, Mp4OutputFormat, BufferTarget, CanvasSource, getFirstEncodableVideoCodec } = lib;
  const { fmt, duration } = painter.scene, even = v => 2 * Math.round(v / 2);
  const canvas = document.createElement('canvas');
  canvas.width = height;
  canvas.height = even(height * fmt.h / fmt.w);
  const g = canvas.getContext('2d', { alpha: false }), frames = Math.floor(duration * fps);
  const bitrate = Math.round(canvas.width * canvas.height * fps * .16);
  const stop = () => { if (signal.aborted) throw new DOMException('Cancelled', 'AbortError'); };
  let codec = null;
  if ('VideoEncoder' in window) codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: canvas.width, height: canvas.height, bitrate });
  if (!codec) return record(painter, canvas, g, { fps, bitrate, stop, onprogress });

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  try {
    let paused = performance.now();
    for (let i = 0; i < frames; i++) {
      stop();
      painter.frame(g, i / fps);
      await source.add(i / fps, 1 / fps);
      onprogress((i + 1) / frames);
      if (performance.now() - paused > 60) { await new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); paused = performance.now(); }
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return { blob: new Blob([output.target.buffer], { type: 'video/mp4' }), ext: 'mp4', codec };
}

function record(painter, canvas, g, { fps, bitrate, stop, onprogress }) {
  if (!('MediaRecorder' in window) || !canvas.captureStream) throw new Error('This browser cannot make videos. Try the latest Chrome, Edge or Safari.');
  const type = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
  const { duration } = painter.scene;
  painter.frame(g, 0);
  return new Promise((resolve, reject) => {
    const rec = new MediaRecorder(canvas.captureStream(fps), { mimeType: type, videoBitsPerSecond: bitrate }), parts = [];
    let t0;
    rec.ondataavailable = e => parts.push(e.data);
    rec.onerror = e => reject(e.error);
    rec.onstop = () => { const mime = (type ?? 'video/webm').split(';')[0]; resolve({ blob: new Blob(parts, { type: mime }), ext: mime.split('/')[1], codec: type }); };
    const tick = now => {
      try {
        stop();
        const t = (now - (t0 ??= now)) / 1000;
        painter.frame(g, t);
        onprogress(Math.min(t / duration, 1));
        if (t < duration) requestAnimationFrame(tick); else rec.stop();
      } catch (e) { rec.onstop = null; rec.stop(); reject(e); }
    };
    rec.start(1000);
    requestAnimationFrame(tick);
  });
}
