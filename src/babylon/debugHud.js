export class DebugHud {
  constructor({ engine, scene, camera, terrain, treeField, rendererLabel }) {
    this.engine = engine;
    this.scene = scene;
    this.camera = camera;
    this.terrain = terrain;
    this.treeField = treeField;
    this.rendererLabel = rendererLabel;
    this.stage = "Creating scene";
    this.errors = [];
    this.fps = 0;
    this.cameraTelemetry = null;
    this.frameMs = 0;
    this.maxFrameMs = 0;
    this.longFrames = 0;
    this.lastFrame = performance.now();
    this.lastUpdate = 0;
    this.visible = true;

    this.root = document.createElement("section");
    this.root.id = "babylon-debug-hud";
    this.root.style.cssText = "position:fixed;z-index:900;left:14px;bottom:14px;width:min(440px,calc(100vw - 28px));max-height:58vh;overflow:hidden;border:1px solid rgba(160,205,235,.42);border-radius:11px;background:rgba(8,18,29,.91);box-shadow:0 8px 28px #0008;color:#eaf4ff;font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;backdrop-filter:blur(12px);pointer-events:auto";
    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;gap:8px;padding:9px 10px;background:rgba(45,83,112,.45);font:700 11px system-ui,sans-serif;letter-spacing:.07em";
    const heading = document.createElement("span");
    heading.textContent = "BABYLON LIVE DIAGNOSTICS";
    heading.style.flex = "1";
    const copy = document.createElement("button");
    copy.textContent = "COPY REPORT";
    copy.style.cssText = "border:1px solid #8ab8d6;border-radius:5px;padding:5px 7px;background:#21445d;color:white;font:700 10px system-ui;cursor:pointer";
    copy.addEventListener("click", () => this.copyReport(copy));
    const toggle = document.createElement("button");
    toggle.textContent = "HIDE";
    toggle.style.cssText = copy.style.cssText;
    toggle.addEventListener("click", () => this.setVisible(false));
    header.append(heading, copy, toggle);
    this.body = document.createElement("pre");
    this.body.style.cssText = "margin:0;padding:10px;max-height:calc(58vh - 42px);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:#d7e7f4";
    this.root.append(header, this.body);
    document.body.appendChild(this.root);
    this.toggleButton = document.createElement("button");
    this.toggleButton.textContent = "SHOW DEBUG";
    this.toggleButton.style.cssText = "display:none;position:fixed;z-index:900;left:14px;bottom:14px;border:1px solid #8ab8d6;border-radius:6px;padding:8px 10px;background:rgba(8,18,29,.92);color:white;font:700 11px system-ui;cursor:pointer";
    this.toggleButton.addEventListener("click", () => this.setVisible(true));
    document.body.appendChild(this.toggleButton);

    window.addEventListener("keydown", event => {
      if (event.code === "F3") {
        event.preventDefault();
        this.setVisible(!this.visible);
      }
    });
    window.addEventListener("error", event => this.addError("window.error", event.message || "Unknown browser error"));
    window.addEventListener("unhandledrejection", event => {
      const reason = event.reason;
      this.addError("unhandled rejection", reason?.stack || reason?.message || String(reason));
    });
    window.addEventListener("webglcontextlost", () => this.addError("GPU", "WebGL context lost"));
    window.addEventListener("webglcontextrestored", () => this.addError("GPU", "WebGL context restored"));
    this.render();
  }

  setVisible(visible) {
    this.visible = visible;
    this.root.style.display = visible ? "block" : "none";
    this.toggleButton.style.display = visible ? "none" : "block";
  }

  setStage(stage) {
    this.stage = stage;
    this.render();
  }

  addError(type, message) {
    this.errors.unshift({ time: new Date().toLocaleTimeString(), type, message: String(message).slice(0, 500) });
    this.errors.length = Math.min(this.errors.length, 8);
    this.render();
  }

  setCameraTelemetry(telemetry) {
    this.cameraTelemetry = telemetry;
  }

  sampleFrame(now) {
    const delta = now - this.lastFrame;
    this.lastFrame = now;
    if (Number.isFinite(delta) && delta > 0) {
      this.frameMs = delta;
      this.maxFrameMs = Math.max(this.maxFrameMs, delta);
      if (delta > 50) this.longFrames++;
    }
  }

  snapshot() {
    const p = this.camera.position;
    const r = this.camera.rotation;
    const memory = performance.memory;
    const caps = this.engine.getCaps?.() || {};
    const active = this.scene.getActiveMeshes?.();
    const drawCalls = this.engine._drawCalls?.current ?? this.engine._drawCalls?.count ?? "n/a";
    return {
      capturedAt: new Date().toISOString(),
      build: document.getElementById("active-renderer-badge")?.textContent || "unknown",
      renderer: this.rendererLabel,
      stage: this.stage,
      fps: this.fps,
      frameMs: Number(this.frameMs.toFixed(1)),
      maxFrameMs: Number(this.maxFrameMs.toFixed(1)),
      longFramesOver50ms: this.longFrames,
      camera: {
        position: [p.x, p.y, p.z].map(v => Number(v.toFixed(2))),
        rotation: [r.x, r.y, r.z].map(v => Number(v.toFixed(3))),
        speed: this.camera.speed,
        moving: this.camera.cameraDirection ? [this.camera.cameraDirection.x, this.camera.cameraDirection.y, this.camera.cameraDirection.z].some(v => Math.abs(v) > 0.001) : "n/a",
        telemetry: this.cameraTelemetry ? {
          positionDeltaPerFrame: this.cameraTelemetry.positionDelta,
          rotationDeltaPerFrame: this.cameraTelemetry.rotationDelta,
          measuredSpeed: this.cameraTelemetry.measuredSpeed,
          acceleration: this.cameraTelemetry.acceleration,
          input: this.cameraTelemetry.input,
          stationaryMotionFrames: this.cameraTelemetry.stationaryMotionFrames,
          settings: this.cameraTelemetry.cameraSettings,
          recentSamples: this.cameraTelemetry.recentSamples
        } : "warming up"
      },
      terrain: this.terrain.debugStats?.() || this.terrain.stats(),
      trees: this.treeField.debugStats?.() || this.treeField.stats(),
      scene: {
        activeMeshes: active?.length ?? "n/a",
        totalMeshes: this.scene.meshes?.length ?? "n/a",
        totalVertices: this.scene.getTotalVertices?.() ?? "n/a",
        drawCalls: drawCalls,
        maxTextureSize: caps.maxTextureSize ?? "n/a",
        hardwareScaling: this.engine.getHardwareScalingLevel?.() ?? "n/a"
      },
      browser: {
        userAgent: navigator.userAgent,
        viewport: [innerWidth, innerHeight],
        devicePixelRatio: devicePixelRatio,
        deviceMemoryGB: navigator.deviceMemory ?? "n/a",
        jsHeapMB: memory ? Number((memory.usedJSHeapSize / 1048576).toFixed(1)) : "not exposed"
      },
      errors: this.errors
    };
  }

  render() {
    if (!this.body) return;
    const s = this.snapshot();
    const t = s.terrain;
    const tr = s.trees;
    const lines = [
      "STATUS",
      "  stage: " + s.stage,
      "  renderer: " + s.renderer + " | FPS: " + s.fps + " | frame: " + s.frameMs + " ms",
      "  worst frame: " + s.maxFrameMs + " ms | frames >50ms: " + s.longFramesOver50ms,
      "",
      "CAMERA",
      "  xyz: " + s.camera.position.join(", "),
      "  rotation: " + s.camera.rotation.join(", ") + " | speed: " + s.camera.speed,
      "  camera telemetry: " + JSON.stringify(s.camera.telemetry, null, 2).replace(/^/gm, "    "),
      "",
      "TERRAIN",
      typeof t === "string" ? "  " + t : "  " + JSON.stringify(t, null, 2).replace(/^/gm, "  "),
      "",
      "TREES",
      typeof tr === "string" ? "  " + tr : "  " + JSON.stringify(tr, null, 2).replace(/^/gm, "  "),
      "",
      "RENDERER / SCENE",
      "  active meshes: " + s.scene.activeMeshes + " | total meshes: " + s.scene.totalMeshes,
      "  vertices: " + s.scene.totalVertices + " | draw calls: " + s.scene.drawCalls,
      "  max texture: " + s.scene.maxTextureSize + " | hardware scale: " + s.scene.hardwareScaling,
      "",
      "DEVICE",
      "  viewport: " + s.browser.viewport.join("x") + " | DPR: " + s.browser.devicePixelRatio,
      "  device memory: " + s.browser.deviceMemoryGB + " GB | JS heap: " + s.browser.jsHeapMB + " MB",
      "  browser: " + s.browser.userAgent,
      "",
      "RECENT ERRORS (" + s.errors.length + ")",
      ...(s.errors.length ? s.errors.map(e => "  [" + e.time + "] " + e.type + ": " + e.message) : ["  none captured"]),
      "",
      "Use COPY REPORT to copy this entire diagnostic snapshot. Press F3 to hide/show."
    ];
    this.body.textContent = lines.join("\n");
  }

  async copyReport(button) {
    const report = JSON.stringify(this.snapshot(), null, 2);
    try {
      await navigator.clipboard.writeText(report);
      button.textContent = "COPIED";
    } catch {
      const area = document.createElement("textarea");
      area.value = report;
      area.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      button.textContent = ok ? "COPIED" : "SELECT REPORT";
      if (!ok) this.body.textContent = report;
    }
    setTimeout(() => { button.textContent = "COPY REPORT"; }, 1800);
  }

  update(fps) {
    this.fps = fps;
    const now = performance.now();
    if (now - this.lastUpdate < 500) return;
    this.lastUpdate = now;
    this.render();
  }
}
