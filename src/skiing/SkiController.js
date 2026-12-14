// Third-person ski controller: slope gravity, carving, braking, jumping, and drag-look camera.
import * as THREE from 'three';

const G = 9.81;
const MAX_SPEED = 34; // m/s
const SAMPLE = 4;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const expApproach = (current, target, rate, dt) => THREE.MathUtils.lerp(current, target, 1 - Math.exp(-rate * dt));

export class SkiController {
  constructor(scene, camera, terrain, domElement) {
    this.camera = camera;
    this.terrain = terrain;
    this.domElement = domElement;
    this.position = new THREE.Vector3(0, 0, 0);
    this.velocity = new THREE.Vector3();
    this.heading = 0;
    this.verticalVelocity = 0;
    this.grounded = false;
    this.ready = false;
    this.speedKmh = 0;
    this.spawn = new THREE.Vector3();
    this.keys = new Set();
    this.jumpQueued = false;
    this.steer = 0;
    this.cameraYawOffset = 0;
    this.cameraPitch = 0.22;
    this.cameraDistance = 9;
    this.pointerId = null;
    this.lastPointer = null;

    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);
    this.skier = new THREE.Group();
    this.root.add(this.skier);
    this._buildSkier();

    this._onKeyDown = e => {
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight', 'KeyR'].includes(e.code)) e.preventDefault();
      if (e.code === 'Space' && !e.repeat) this.jumpQueued = true;
      if (e.code === 'KeyR' && !e.repeat) this.reset();
      this.keys.add(e.code);
    };
    this._onKeyUp = e => this.keys.delete(e.code);
    this._onBlur = () => { this.keys.clear(); this.pointerId = null; this.lastPointer = null; };
    this._onPointerDown = e => {
      if (e.button !== 0) return;
      this.pointerId = e.pointerId;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      this.domElement.setPointerCapture?.(e.pointerId);
      this.domElement.style.cursor = 'grabbing';
    };
    this._onPointerMove = e => {
      if (this.pointerId !== e.pointerId || !this.lastPointer) return;
      const dx = e.clientX - this.lastPointer.x, dy = e.clientY - this.lastPointer.y;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      this.cameraYawOffset -= dx * 0.006;
      this.cameraPitch = clamp(this.cameraPitch + dy * 0.004, -0.08, 0.82);
    };
    this._onPointerUp = e => {
      if (this.pointerId !== e.pointerId) return;
      this.pointerId = null; this.lastPointer = null;
      this.domElement.style.cursor = 'grab';
    };

    addEventListener('keydown', this._onKeyDown);
    addEventListener('keyup', this._onKeyUp);
    addEventListener('blur', this._onBlur);
    this.domElement.addEventListener('pointerdown', this._onPointerDown);
    this.domElement.addEventListener('pointermove', this._onPointerMove);
    this.domElement.addEventListener('pointerup', this._onPointerUp);
    this.domElement.addEventListener('pointercancel', this._onPointerUp);
    this.domElement.style.touchAction = 'none';
    this.domElement.style.cursor = 'grab';
  }

  _buildSkier() {
    const skiMat = new THREE.MeshStandardMaterial({ color: 0x202b36, roughness: 0.42, metalness: 0.18 });
    const topMat = new THREE.MeshStandardMaterial({ color: 0xf06a32, roughness: 0.72 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x182b42, roughness: 0.85 });
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0xe8f2f8, roughness: 0.35, metalness: 0.08 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x111820, roughness: 0.65 });

    const skiGeo = new THREE.BoxGeometry(0.13, 0.055, 2.05);
    for (const x of [-0.19, 0.19]) {
      const ski = new THREE.Mesh(skiGeo, skiMat);
      ski.position.set(x, 0.07, 0.03);
      this.skier.add(ski);
    }
    const bootGeo = new THREE.BoxGeometry(0.19, 0.18, 0.28);
    for (const x of [-0.19, 0.19]) {
      const boot = new THREE.Mesh(bootGeo, bootMat);
      boot.position.set(x, 0.19, 0.02);
      this.skier.add(boot);
    }

    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.42, 3, 7), pantsMat);
    legs.position.set(0, 0.57, 0.04);
    this.skier.add(legs);
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.48, 4, 8), topMat);
    torso.position.set(0, 1.13, 0.03);
    torso.rotation.x = -0.16;
    this.skier.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), helmetMat);
    head.position.set(0, 1.67, -0.015);
    this.skier.add(head);
    const goggles = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.055, 0.045), skiMat);
    goggles.position.set(0, 1.69, -0.15);
    this.skier.add(goggles);

    const poleGeo = new THREE.CylinderGeometry(0.012, 0.018, 1.05, 5);
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(poleGeo, skiMat);
      pole.position.set(side * 0.39, 0.79, -0.02);
      pole.rotation.z = side * -0.18;
      pole.rotation.x = -0.12;
      this.skier.add(pole);
    }
  }

  placeAtSpawn(x = 0, z = 0) {
    if (this.ready) return false;
    const y = this.terrain.getHeight(x, z);
    if (y === undefined) return false;
    this.position.set(x, y, z);
    this.spawn.copy(this.position);
    this.velocity.set(0, 0, 0);
    this.verticalVelocity = 0;
    this.grounded = true;
    this.ready = true;
    this.root.position.copy(this.position);
    this.root.rotation.y = -this.heading;
    this.root.visible = true;
    this._updateCamera(1);
    return true;
  }

  reset() {
    if (!this.ready) return;
    const y = this.terrain.getHeight(this.spawn.x, this.spawn.z);
    if (y === undefined) return;
    this.position.copy(this.spawn);
    this.position.y = y;
    this.velocity.set(0, 0, 0);
    this.verticalVelocity = 0;
    this.heading = 0;
    this.grounded = true;
  }

  _slope(x, z, centerHeight) {
    const l = this.terrain.getHeight(x - SAMPLE, z), r = this.terrain.getHeight(x + SAMPLE, z);
    const n = this.terrain.getHeight(x, z - SAMPLE), s = this.terrain.getHeight(x, z + SAMPLE);
    let gx = 0, gz = 0;
    if (l !== undefined && r !== undefined) gx = (r - l) / (2 * SAMPLE);
    else if (r !== undefined) gx = (r - centerHeight) / SAMPLE;
    else if (l !== undefined) gx = (centerHeight - l) / SAMPLE;
    if (n !== undefined && s !== undefined) gz = (s - n) / (2 * SAMPLE);
    else if (s !== undefined) gz = (s - centerHeight) / SAMPLE;
    else if (n !== undefined) gz = (centerHeight - n) / SAMPLE;
    return { gx, gz };
  }

  update(dt) {
    dt = Math.min(Math.max(dt, 0), 0.04);
    if (!this.ready) { this._updateCamera(dt); return; }

    const ground = this.terrain.getHeight(this.position.x, this.position.z);
    if (ground === undefined) { this._updateCamera(dt); return; }
    if (!this.grounded && this.position.y <= ground + 0.12 && this.verticalVelocity <= 0) {
      this.position.y = ground;
      this.verticalVelocity = 0;
      this.grounded = true;
    }
    if (this.grounded) this.position.y = ground;

    const steerInput = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const braking = this.keys.has('KeyS');
    const tuck = this.keys.has('KeyW') || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    let vx = this.velocity.x, vz = this.velocity.z;
    let speed = Math.hypot(vx, vz);

    if (this.grounded) {
      const slope = this._slope(this.position.x, this.position.z, ground);
      vx += -slope.gx * G * dt;
      vz += -slope.gz * G * dt;
    }

    const turnRate = 0.35 + 1.05 * clamp(speed / 12, 0, 1);
    const turn = steerInput * turnRate * dt * (this.grounded ? 1 : 0.35);
    if (Math.abs(turn) > 0) {
      const c = Math.cos(turn), s = Math.sin(turn);
      const rx = vx * c - vz * s, rz = vx * s + vz * c;
      vx = rx; vz = rz;
      this.heading += turn;
    }

    if (this.keys.has('KeyW') && speed < MAX_SPEED) {
      const forwardX = Math.sin(this.heading), forwardZ = -Math.cos(this.heading);
      vx += forwardX * 2.7 * dt;
      vz += forwardZ * 2.7 * dt;
    }

    const drag = braking ? 7.2 : tuck ? 0.035 : 0.16;
    const damping = Math.exp(-drag * dt);
    vx *= damping; vz *= damping;
    speed = Math.hypot(vx, vz);
    if (speed > MAX_SPEED) { const f = MAX_SPEED / speed; vx *= f; vz *= f; }

    let nextX = this.position.x + vx * dt;
    let nextZ = this.position.z + vz * dt;
    let nextGround = this.terrain.getHeight(nextX, nextZ);
    if (nextGround === undefined) {
      // Don't ski into terrain that has not streamed in yet.
      nextX = this.position.x; nextZ = this.position.z;
      vx *= 0.35; vz *= 0.35;
      nextGround = ground;
    }

    this.position.x = nextX;
    this.position.z = nextZ;
    this.velocity.x = vx;
    this.velocity.z = vz;

    if (this.jumpQueued && this.grounded) {
      this.verticalVelocity = 5.2;
      this.grounded = false;
    }
    this.jumpQueued = false;

    if (!this.grounded) {
      this.verticalVelocity -= G * dt;
      this.position.y += this.verticalVelocity * dt;
      if (this.position.y <= nextGround && this.verticalVelocity <= 0) {
        this.position.y = nextGround;
        this.verticalVelocity = 0;
        this.grounded = true;
      }
    } else {
      this.position.y = nextGround;
    }

    speed = Math.hypot(vx, vz);
    this.speedKmh = speed * 3.6;
    if (speed > 0.65) this.heading = Math.atan2(vx, -vz);
    this.steer = steerInput;
    this.root.position.copy(this.position);
    this.root.rotation.y = -this.heading;
    this.skier.rotation.z = expApproach(this.skier.rotation.z, -steerInput * 0.12, 9, dt);
    this._updateCamera(dt);
  }

  _updateCamera(dt) {
    const yaw = -this.heading + this.cameraYawOffset;
    const horizontal = this.cameraDistance * Math.cos(this.cameraPitch);
    const target = new THREE.Vector3(this.position.x, this.position.y + 1.1, this.position.z);
    const desired = new THREE.Vector3(
      this.position.x + Math.sin(yaw) * horizontal,
      this.position.y + 1.1 + Math.sin(this.cameraPitch) * this.cameraDistance,
      this.position.z + Math.cos(yaw) * horizontal
    );
    this.camera.position.lerp(desired, 1 - Math.exp(-7 * dt));
    this.camera.lookAt(target);
  }

  stats() {
    return this.ready ? `${Math.round(this.speedKmh)} km/h · ${this.grounded ? 'on snow' : 'airborne'}` : 'Waiting for spawn terrain';
  }
}
