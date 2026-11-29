export class AudioMonitor {
  constructor() {
    this.sources = new Map();
    try {
      this.context = new AudioContext();
      this.context.resume().catch(() => {});
    } catch {
      // Audio meters are optional when Web Audio is unavailable.
    }
  }

  attach(name, stream) {
    if (!this.context) return;
    const source = this.context.createMediaStreamSource(stream);
    const analyser = this.context.createAnalyser();
    source.connect(analyser);
    this.sources.set(name, {source, analyser, data: new Float32Array(analyser.fftSize)});
  }

  level(name) {
    const input = this.sources.get(name);
    if (!input || this.context.state !== "running") return null;
    input.analyser.getFloatTimeDomainData(input.data);
    return Math.sqrt(input.data.reduce((sum, v) => sum + v * v, 0) / input.data.length);
  }

  close() {
    this.sources.forEach(({source, analyser}) => {
      source.disconnect();
      analyser.disconnect();
    });
    this.sources.clear();
    this.context?.close().catch(() => {});
  }
}
