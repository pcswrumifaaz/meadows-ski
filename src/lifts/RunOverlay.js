// Piste data is retained for tree clearing and diagnostics, but piste ribbons/markers are intentionally not rendered.
export class RunOverlay {
  constructor() {
    this.runCount = 0;
    this.areaCount = 0;
  }

  setData(data = {}) {
    this.runCount = Array.isArray(data.runs) ? data.runs.length : 0;
    this.areaCount = Array.isArray(data.areas) ? data.areas.length : 0;
  }

  update() {
    // Deliberately no meshes: the snow surface stays visually clean.
  }

  stats() {
    return `${this.runCount} piste lines + ${this.areaCount} areas (markers hidden)`;
  }
}
