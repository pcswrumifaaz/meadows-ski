
 // Geographic data adapter; the visual overlay port is not yet implemented.
export class BabylonRunOverlay {
  constructor() { this.runCount = 0; this.areaCount = 0; this.implemented = false; }
  setData(data = {}) {
    this.runCount = data.runs?.length || 0;
    this.areaCount = data.areas?.length || 0;
  }
  update() {}
}
