// Third-person ski controller with slope physics, speed-dependent carving, terrain alignment,
// and a procedurally articulated skier. Coordinates: skier faces local -Z; world Y is up.
import * as THREE from 'three';

const G = 9.81;
const MAX_SPEED = 32;          // m/s
const HEIGHT_SAMPLE = 4;       // terrain gradient sample spacing, metres
const SUBSTEP = 1 / 60;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const damp = (a, b, rate, dt) => THREE.MathUtils.lerp(a, b, 1 - Math.exp(-rate * dt));
const angleDelta = (target, current) => Math.atan2(Math.sin(target - current), Math.cos(target - current));

function makeCapsule(radius, length, material, radial = 9) {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 4, radial), material);
  mesh.position.y = -length * 0.5;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export class SkiController {
  constructor(scene, camera, terrain, domElement, liftSystem = null) {
    this.camera = camera;
    this.terrain = terrain;
    this.domElement = domElement;
    this.liftSystem = liftSystem;
    this.liftRide = null;

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.heading = 0;
    this.verticalVelocity = 0;
    this.grounded = false;
    this.ready = false;
    this.speedKmh = 0;
    this.spawn = new THREE.Vector3();
    this.normal = new THREE.Vector3(0, 1, 0);
    this.keys = new Set();
    this.jumpQueued = false;
    this.steer = 0;
    this.turnRate = 0;
    this.skid = 0;
    this.hockeyStopActive = false;
    this.cameraYawOffset = 0;
    this.cameraPitch = 0.20;
    this.freecam = false;
    this.freecamYaw = 0;
    this.freecamPitch = 0;
    this.freecamSpeed = 35;
    this.cameraDistance = 9;
    this.pointerId = null;
    this.lastPointer = null;
    this.time = 0;
    this.landingPulse = 0;

    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);
    this.skier = new THREE.Group();
    this.root.add(this.skier);
    this._buildSkier();

    this._onKeyDown = e => {
      if (e.code === 'KeyF' && !e.repeat) {
        e.preventDefault();
        this._toggleFreecam();
        return;
      }
      if (this.freecam) {
        if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight'].includes(e.code)) {
          if (e.code.startsWith('Key')) e.preventDefault();
          this.keys.add(e.code);
        }
        return;
      }
      if (['KeyW','KeyA','KeyS','KeyD','Space','ShiftLeft','ShiftRight','KeyR','KeyE'].includes(e.code)) e.preventDefault();
      if (e.code === 'Space' && !e.repeat && !this.liftRide) this.jumpQueued = true;
      if (e.code === 'KeyR' && !e.repeat) this.reset();
      if (e.code === 'KeyE' && !e.repeat) this._interactWithLift();
      this.keys.add(e.code);
    };
    this._onKeyUp = e => this.keys.delete(e.code);
    this._onBlur = () => {
      this.keys.clear();
      this.pointerId = null;
      this.lastPointer = null;
      this.domElement.style.cursor = 'grab';
    };
    this._onPointerDown = e => {
      if (e.button !== 0) return;
      this.pointerId = e.pointerId;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      this.domElement.setPointerCapture?.(e.pointerId);
      this.domElement.style.cursor = 'grabbing';
    };
    this._onPointerMove = e => {
      if (this.pointerId !== e.pointerId || !this.lastPointer) return;
      const dx = e.clientX - this.lastPointer.x;
      const dy = e.clientY - this.lastPointer.y;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      if (this.freecam) {
        this.freecamYaw -= dx * 0.0042; // Inverted horizontal look: drag left looks right, drag right looks left.
        this.freecamPitch = clamp(this.freecamPitch - dy * 0.0035, -1.48, 1.48);
      } else {
        this.cameraYawOffset -= dx * 0.0055;
        this.cameraPitch = clamp(this.cameraPitch + dy * 0.0035, -0.10, 0.72);
      }
    };
    this._onPointerUp = e => {
      if (this.pointerId !== e.pointerId) return;
      this.pointerId = null;
      this.lastPointer = null;
      this.domElement.style.cursor = 'grab';
    };
    this._onWheel = e => {
      e.preventDefault();
      this.cameraDistance = clamp(this.cameraDistance + Math.sign(e.deltaY) * Math.min(1.5, Math.abs(e.deltaY) * 0.003), 5.5, 15);
    };

    addEventListener('keydown', this._onKeyDown);
    addEventListener('keyup', this._onKeyUp);
    addEventListener('blur', this._onBlur);
    this.domElement.addEventListener('pointerdown', this._onPointerDown);
    this.domElement.addEventListener('pointermove', this._onPointerMove);
    this.domElement.addEventListener('pointerup', this._onPointerUp);
    this.domElement.addEventListener('pointercancel', this._onPointerUp);
    this.domElement.addEventListener('wheel', this._onWheel, { passive: false });
    this.domElement.style.touchAction = 'none';
    this.domElement.style.cursor = 'grab';

    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._back = new THREE.Vector3();
    this._basis = new THREE.Matrix4();
    this._targetQuaternion = new THREE.Quaternion();
    this._cameraTarget = new THREE.Vector3();
    this._cameraDesired = new THREE.Vector3();
    this._cameraLook = new THREE.Vector3();
    this._cameraLookInitialized = false;
    this._freeForward = new THREE.Vector3();
    this._freeRight = new THREE.Vector3();
    this._freeLookTarget = new THREE.Vector3();
  }

  _buildSkier() {
    const mat = {
      jacket: new THREE.MeshStandardMaterial({ color: 0xe65b2f, roughness: 0.78 }),
      pants: new THREE.MeshStandardMaterial({ color: 0x172a40, roughness: 0.9 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x101820, roughness: 0.62 }),
      helmet: new THREE.MeshStandardMaterial({ color: 0xe9f2f6, roughness: 0.38 }),
      lens: new THREE.MeshStandardMaterial({ color: 0x172b39, metalness: 0.42, roughness: 0.22 }),
      glove: new THREE.MeshStandardMaterial({ color: 0x202932, roughness: 0.8 }),
      trim: new THREE.MeshStandardMaterial({ color: 0xf4f7f8, roughness: 0.65 }),
      ski: new THREE.MeshStandardMaterial({ color: 0x202d3a, roughness: 0.38, metalness: 0.18 }),
      skiTop: new THREE.MeshStandardMaterial({ color: 0xe65b2f, roughness: 0.52 }),
      binding: new THREE.MeshStandardMaterial({ color: 0xcbd4dc, roughness: 0.42, metalness: 0.35 })
    };

    // Long, tapered skis with rounded upturned tips, bindings and boots.
    const skiShape = new THREE.Shape();
    skiShape.moveTo(-0.075, -1.12);
    skiShape.lineTo(0.075, -1.12);
    skiShape.lineTo(0.082, 0.88);
    skiShape.quadraticCurveTo(0.085, 1.17, 0, 1.29);
    skiShape.quadraticCurveTo(-0.085, 1.17, -0.082, 0.88);
    skiShape.lineTo(-0.075, -1.12);
    const skiGeo = new THREE.ExtrudeGeometry(skiShape, {
      depth: 0.045, bevelEnabled: true, bevelSegments: 2,
      steps: 1, bevelSize: 0.012, bevelThickness: 0.009, curveSegments: 5
    });
    skiGeo.rotateX(-Math.PI / 2);
    const skis = [];
    const legs = [];
    const bootGeo = new THREE.BoxGeometry(0.19, 0.18, 0.31);
    const bindingGeo = new THREE.BoxGeometry(0.15, 0.10, 0.35);

    for (const side of [-1, 1]) {
      const skiRig = new THREE.Group();
      skiRig.position.set(side * 0.19, 0.035, 0);
      const board = new THREE.Mesh(skiGeo, mat.ski);
      board.castShadow = true;
      skiRig.add(board);
      const topStripe = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.012, 0.68), mat.skiTop);
      topStripe.position.set(0, 0.055, -0.22);
      skiRig.add(topStripe);
      const binding = new THREE.Mesh(bindingGeo, mat.binding);
      binding.position.set(0, 0.105, 0.03);
      skiRig.add(binding);
      this.skier.add(skiRig);
      skis.push(skiRig);

      const boot = new THREE.Mesh(bootGeo, mat.dark);
      boot.position.set(side * 0.19, 0.17, -0.01);
      this.skier.add(boot);

      const upper = new THREE.Group();
      upper.position.set(side * 0.17, 0.78, 0.015);
      upper.add(makeCapsule(0.105, 0.34, mat.pants));
      this.skier.add(upper);
      const lower = new THREE.Group();
      lower.position.y = -0.35;
      upper.add(lower);
      lower.add(makeCapsule(0.078, 0.34, mat.pants));
      legs.push({ upper, lower, side });
    }
    this.skiRigs = skis;
    this.legs = legs;

    // Pelvis and articulated torso.
    this.pelvis = new THREE.Group();
    this.pelvis.position.y = 0.78;
    this.skier.add(this.pelvis);
    const hips = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.23, 0.25), mat.pants);
    hips.position.y = -0.01;
    this.pelvis.add(hips);

    this.torso = new THREE.Group();
    this.torso.position.y = 0.08;
    this.pelvis.add(this.torso);
    const jacketBody = makeCapsule(0.225, 0.43, mat.jacket, 10);
    jacketBody.position.y = 0.22; // torso pivot is at the waist; the jacket rises toward the shoulders.
    this.torso.add(jacketBody);
    const jacketHem = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.16, 0.27), mat.jacket);
    jacketHem.position.y = -0.08;
    this.torso.add(jacketHem);

    const zipper = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.52, 0.012), mat.trim);
    zipper.position.set(0, 0.24, -0.218);
    this.torso.add(zipper);
    const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.36, 0.13), mat.dark);
    backpack.position.set(0, 0.22, 0.22);
    this.torso.add(backpack);

    // Head, helmet shell, goggles and face covering.
    this.head = new THREE.Group();
    this.head.position.set(0, 0.66, -0.015);
    this.torso.add(this.head);
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.142, 14, 12), mat.glove);
    this.head.add(face);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.68), mat.helmet);
    helmet.position.y = 0.055;
    this.head.add(helmet);
    const goggles = new THREE.Mesh(new THREE.BoxGeometry(0.255, 0.064, 0.052), mat.lens);
    goggles.position.set(0, 0.015, -0.125);
    this.head.add(goggles);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.085, 0.13, 8), mat.jacket);
    neck.position.set(0, 0.49, 0);
    this.torso.add(neck);

    // Shoulder, elbow and hand pivots with poles attached at the grips.
    this.arms = [];
    const poleGeo = new THREE.CylinderGeometry(0.009, 0.014, 1.12, 7);
    const basketGeo = new THREE.TorusGeometry(0.045, 0.007, 5, 10);
    for (const side of [-1, 1]) {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.255, 0.43, -0.015);
      this.torso.add(shoulder);
      shoulder.add(makeCapsule(0.075, 0.31, mat.jacket));
      const elbow = new THREE.Group();
      elbow.position.y = -0.31;
      shoulder.add(elbow);
      elbow.add(makeCapsule(0.061, 0.29, mat.jacket));
      const hand = new THREE.Group();
      hand.position.set(0, -0.30, -0.015);
      elbow.add(hand);
      const glove = new THREE.Mesh(new THREE.SphereGeometry(0.075, 9, 8), mat.glove);
      hand.add(glove);

      const pole = new THREE.Group();
      pole.position.set(0, -0.025, -0.015);
      hand.add(pole);
      const shaft = new THREE.Mesh(poleGeo, mat.binding);
      shaft.position.y = -0.53;
      shaft.rotation.x = 0.24;
      pole.add(shaft);
      const basket = new THREE.Mesh(basketGeo, mat.dark);
      basket.position.set(0, -1.035, -0.25);
      pole.add(basket);
      this.arms.push({ shoulder, elbow, hand, pole, side });
    }
  }


  _toggleFreecam() {
    if (!this.freecam) {
      // Capture the exact view direction from the current third-person camera.
      this.camera.updateMatrixWorld(true);
      this.camera.getWorldDirection(this._freeForward);
      this.freecamYaw = Math.atan2(this._freeForward.x, -this._freeForward.z);
      this.freecamPitch = Math.asin(clamp(this._freeForward.y, -0.999, 0.999));
      this.freecam = true;
      this.keys.clear();
      this.pointerId = null;
      this.lastPointer = null;
      this.domElement.style.cursor = 'grab';
    } else {
      this.freecam = false;
      this.keys.clear();
      this.pointerId = null;
      this.lastPointer = null;
      this._cameraLookInitialized = false;
      this.domElement.style.cursor = 'grab';
    }
  }

  _updateFreecam(dt) {
    const cp = Math.cos(this.freecamPitch);
    this._freeForward.set(
      Math.sin(this.freecamYaw) * cp,
      Math.sin(this.freecamPitch),
      -Math.cos(this.freecamYaw) * cp
    ).normalize();
    this._freeRight.set(Math.cos(this.freecamYaw), 0, Math.sin(this.freecamYaw)).normalize();

    const forwardInput = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    // Standard lateral movement: A strafes left, D strafes right.
    const rightInput = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const inputLength = Math.hypot(forwardInput, rightInput);
    const fast = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const slow = this.keys.has('ControlLeft') || this.keys.has('ControlRight');
    const speedMultiplier = slow ? 0.25 : fast ? 4 : 1;
    if (inputLength > 0) {
      const scale = this.freecamSpeed * speedMultiplier * dt / Math.max(1, inputLength);
      this.camera.position.addScaledVector(this._freeForward, forwardInput * scale);
      this.camera.position.addScaledVector(this._freeRight, rightInput * scale);
    }

    this._freeLookTarget.copy(this.camera.position).add(this._freeForward);
    this.camera.lookAt(this._freeLookTarget);
  }

  _interactWithLift() {
    if (this.liftRide) {
      const pose = this.liftSystem?.getRidePose(this.liftRide);
      if (pose?.canExit) this._leaveLift(pose);
      return;
    }
    if (!this.ready || !this.liftSystem) return;
    const handle = this.liftSystem.findBoardableChair(this.position);
    if (!handle) return;
    const pose = this.liftSystem.getRidePose(handle);
    if (!pose) return;
    this.liftRide = handle;
    this.velocity.set(0, 0, 0);
    this.verticalVelocity = 0;
    this.jumpQueued = false;
    this.grounded = false;
    this.speedKmh = pose.speed * 3.6;
    this.heading = pose.heading;
    this.normal.set(0, 1, 0);
    this.position.set(pose.x, pose.y, pose.z);
    this._animateLift(1 / 60);
    this._alignToTerrain(1 / 60);
    this.root.position.copy(this.position);
  }

  _leaveLift(pose) {
    const ground = this.terrain.getHeight(pose.x, pose.z);
    if (ground === undefined) return;
    this.liftRide = null;
    this.position.set(pose.x, ground + 0.04, pose.z);
    this.heading = pose.heading + Math.PI;
    this.velocity.set(Math.sin(this.heading) * 0.8, 0, -Math.cos(this.heading) * 0.8);
    this.verticalVelocity = 0;
    this.grounded = true;
    this.speedKmh = Math.hypot(this.velocity.x, this.velocity.z) * 3.6;
    this.steer = 0;
    this.turnRate = 0;
    this.skid = 0;
    this.hockeyStopActive = false;
    this.normal.set(0, 1, 0);
    this.root.position.copy(this.position);
  }

  _animateLift(dt) {
    const seated = !this.liftRide?.item?.ride?.cabin;
    this.pelvis.rotation.z = damp(this.pelvis.rotation.z, 0, 8, dt);
    this.torso.rotation.z = damp(this.torso.rotation.z, 0, 8, dt);
    this.torso.rotation.x = damp(this.torso.rotation.x, seated ? -0.025 : 0.02, 7, dt);
    this.torso.position.y = 0.08;
    this.head.rotation.z = damp(this.head.rotation.z, 0, 8, dt);
    this.head.rotation.x = damp(this.head.rotation.x, 0.015, 7, dt);
    for (const leg of this.legs) {
      leg.upper.rotation.x = damp(leg.upper.rotation.x, seated ? 0.88 : 0.08, 8, dt);
      leg.lower.rotation.x = damp(leg.lower.rotation.x, seated ? -0.82 : -0.08, 8, dt);
    }
    for (const arm of this.arms) {
      arm.shoulder.rotation.x = damp(arm.shoulder.rotation.x, seated ? 0.38 : 0.12, 8, dt);
      arm.shoulder.rotation.z = damp(arm.shoulder.rotation.z, -arm.side * 0.06, 8, dt);
      arm.elbow.rotation.x = damp(arm.elbow.rotation.x, seated ? -0.48 : -0.12, 8, dt);
      arm.hand.rotation.x = damp(arm.hand.rotation.x, 0.08, 8, dt);
      arm.pole.rotation.x = damp(arm.pole.rotation.x, 0.10, 8, dt);
    }
    for (let i = 0; i < this.skiRigs.length; i++) {
      const ski = this.skiRigs[i];
      const side = i === 0 ? -1 : 1;
      // Ski boards stay roughly horizontal while the seated legs hang below the chair.
      ski.rotation.x = damp(ski.rotation.x, 0, 12, dt);
      ski.rotation.y = damp(ski.rotation.y, 0, 8, dt);
      ski.rotation.z = damp(ski.rotation.z, 0, 8, dt);
      ski.position.x = damp(ski.position.x, side * 0.19, 8, dt);
      ski.position.z = damp(ski.position.z, 0, 8, dt);
    }
    this.skid = 0;
    this.hockeyStopActive = false;
    this.skier.position.y = 0;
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
    this.root.visible = true;
    this._alignToTerrain(1 / 60);
    this._updateCamera(1);
    return true;
  }

  reset() {
    if (!this.ready) return;
    this.liftRide = null;
    const y = this.terrain.getHeight(this.spawn.x, this.spawn.z);
    if (y === undefined) return;
    this.position.copy(this.spawn);
    this.position.y = y;
    this.velocity.set(0, 0, 0);
    this.verticalVelocity = 0;
    this.heading = 0;
    this.grounded = true;
    this.landingPulse = 0;
    this.skid = 0;
    this.hockeyStopActive = false;
    this.steer = 0;
    this.turnRate = 0;
  }

  _sampleSlope(x, z, centerHeight) {
    const e = HEIGHT_SAMPLE;
    const left = this.terrain.getHeight(x - e, z);
    const right = this.terrain.getHeight(x + e, z);
    const back = this.terrain.getHeight(x, z - e);
    const front = this.terrain.getHeight(x, z + e);
    let gx = 0, gz = 0;
    if (left !== undefined && right !== undefined) gx = (right - left) / (2 * e);
    else if (right !== undefined) gx = (right - centerHeight) / e;
    else if (left !== undefined) gx = (centerHeight - left) / e;
    if (back !== undefined && front !== undefined) gz = (front - back) / (2 * e);
    else if (front !== undefined) gz = (front - centerHeight) / e;
    else if (back !== undefined) gz = (centerHeight - back) / e;
    return { gx, gz };
  }

  _step(dt) {
    if (!this.ready) return;
    const ground = this.terrain.getHeight(this.position.x, this.position.z);
    if (ground === undefined) return;

    if (!this.grounded && this.verticalVelocity <= 0 && this.position.y <= ground + 0.06) {
      this.position.y = ground;
      this.verticalVelocity = 0;
      this.grounded = true;
      this.landingPulse = 1;
    }
    if (this.grounded) this.position.y = ground;

    const steerInput = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const braking = this.keys.has('KeyS');
    const pushing = this.keys.has('KeyW');
    const tuck = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    let vx = this.velocity.x;
    let vz = this.velocity.z;
    let speed = Math.hypot(vx, vz);

    // Gravity accelerates the skier down the actual terrain gradient. The
    // normalized tangent-plane projection avoids exaggerated acceleration on steeper faces.
    let slope = { gx: 0, gz: 0 };
    if (this.grounded) {
      slope = this._sampleSlope(this.position.x, this.position.z, ground);
      const gradeScale = 1 / (1 + slope.gx * slope.gx + slope.gz * slope.gz);
      vx += -slope.gx * G * gradeScale * dt;
      vz += -slope.gz * G * gradeScale * dt;
    }
    speed = Math.hypot(vx, vz);

    // A+S / D+S deliberately rotates the skier across the direction of travel,
    // then scrubs speed hard like a hockey stop. S alone is a controlled snowplow brake.
    const hockeyStop = this.grounded && braking && Math.abs(steerInput) > 0.5;
    let turnRate = 0;
    let skidTarget = 0;

    if (hockeyStop) {
      if (speed > 0.12) {
        const travelHeading = Math.atan2(vx, -vz);
        const stopHeading = travelHeading + steerInput * 1.48;
        const delta = angleDelta(stopHeading, this.heading);
        const yawStep = clamp(delta, -7.2 * dt, 7.2 * dt);
        this.heading += yawStep;
        turnRate = yawStep / Math.max(dt, 1e-5);
        skidTarget = clamp(Math.abs(angleDelta(this.heading, travelHeading)) / 1.12, 0, 1);

        const stopDeceleration = 10.8 + Math.min(speed * 0.17, 3.2);
        const stoppedSpeed = Math.max(0, speed - stopDeceleration * dt);
        if (stoppedSpeed < 0.08) {
          vx = 0;
          vz = 0;
        } else {
          const scale = stoppedSpeed / speed;
          vx *= scale;
          vz *= scale;
        }
      } else {
        // Keep the skis set across the fall line while holding the stop at rest.
        const downhillHeading = Math.atan2(-slope.gx, slope.gz);
        if (Math.abs(slope.gx) + Math.abs(slope.gz) > 1e-4) {
          const stopHeading = downhillHeading + steerInput * 1.48;
          const delta = angleDelta(stopHeading, this.heading);
          const yawStep = clamp(delta, -3.0 * dt, 3.0 * dt);
          this.heading += yawStep;
          turnRate = yawStep / Math.max(dt, 1e-5);
        }
        skidTarget = 1;
      }
    } else if (this.grounded && speed > 0.5 && Math.abs(steerInput) > 0.01) {
      // Edge grip creates a speed-sensitive carved arc. Turn rate falls as
      // speed rises, so high-speed turns naturally open into wider-radius turns.
      turnRate = steerInput * clamp(9.0 / Math.max(speed, 5), 0.28, 1.60);
      const turn = turnRate * dt;
      const c = Math.cos(turn), s = Math.sin(turn);
      const rx = vx * c - vz * s;
      const rz = vx * s + vz * c;
      vx = rx;
      vz = rz;
      this.heading = Math.atan2(vx, -vz);
    } else if (this.grounded && speed > 0.35) {
      // Release the edges and let the skis settle back onto the direction of travel.
      const travelHeading = Math.atan2(vx, -vz);
      const delta = angleDelta(travelHeading, this.heading);
      const yawStep = clamp(delta, -8.0 * dt, 8.0 * dt);
      this.heading += yawStep;
      turnRate = yawStep / Math.max(dt, 1e-5);
    } else if (Math.abs(steerInput) > 0.01) {
      // At walking speed, allow a small pivot rather than requiring momentum to turn.
      turnRate = steerInput * (this.grounded ? 2.0 : 0.45);
      this.heading += turnRate * dt;
    }

    // Pole/skate push is intentionally weak and only helps get moving on flats.
    if (pushing && !braking && speed < 4.5) {
      const fx = Math.sin(this.heading), fz = -Math.cos(this.heading);
      vx += fx * 0.55 * dt;
      vz += fz * 0.55 * dt;
    }

    speed = Math.hypot(vx, vz);
    if (speed > 1e-5) {
      // Quadratic air resistance plus small ski/snow resistance. Tucking lowers drag;
      // it does not create free acceleration or an unrealistic speed boost.
      const aero = tuck ? 0.00155 : 0.00235;
      const rolling = this.grounded ? 0.09 : 0.025;
      const snowplowBrake = braking && !hockeyStop && this.grounded ? 3.4 : 0;
      const carveScrub = Math.abs(steerInput) * (this.grounded && !hockeyStop ? 0.10 : 0);
      const decel = aero * speed * speed + rolling + snowplowBrake + carveScrub;
      const newSpeed = Math.max(0, speed - decel * dt);
      const factor = newSpeed / speed;
      vx *= factor;
      vz *= factor;
    }

    speed = Math.hypot(vx, vz);
    if (speed > MAX_SPEED) {
      const factor = MAX_SPEED / speed;
      vx *= factor;
      vz *= factor;
    }

    this.skid = damp(this.skid, skidTarget, hockeyStop ? 11 : 5.5, dt);
    this.hockeyStopActive = hockeyStop;
    const nextX = this.position.x + vx * dt;
    const nextZ = this.position.z + vz * dt;
    const nextGround = this.terrain.getHeight(nextX, nextZ);
    if (nextGround === undefined) {
      // Wait for streaming terrain rather than letting the skier fall into unloaded space.
      this.velocity.multiplyScalar(0.25);
      return;
    }

    this.position.x = nextX;
    this.position.z = nextZ;
    this.velocity.set(vx, 0, vz);

    if (this.jumpQueued && this.grounded) {
      this.verticalVelocity = 5.0;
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
        this.landingPulse = 1;
      }
    } else {
      this.position.y = nextGround;
    }

    speed = Math.hypot(vx, vz);
    this.speedKmh = speed * 3.6;
    this.steer = steerInput;
    this.turnRate = turnRate;
  }

  update(dt) {
    dt = Math.min(Math.max(dt, 0), 0.08);
    if (this.freecam) {
      this._updateFreecam(dt);
      return;
    }
    if (!this.ready) return;
    if (this.liftRide) {
      const pose = this.liftSystem?.getRidePose(this.liftRide);
      if (!pose) {
        this.liftRide = null;
        this.grounded = true;
        return;
      }
      this.position.set(pose.x, pose.y, pose.z);
      this.heading = pose.heading;
      this.speedKmh = pose.speed * 3.6;
      this.normal.set(0, 1, 0);
      this.time += dt;
      this._animateLift(dt);
      this._alignToTerrain(dt);
      this.root.position.copy(this.position);
      this._updateCamera(dt);
      return;
    }
    const steps = Math.max(1, Math.ceil(dt / SUBSTEP));
    const step = steps ? dt / steps : 0;
    for (let i = 0; i < steps; i++) this._step(step);
    this.time += dt;
    this.landingPulse = Math.max(0, this.landingPulse - dt * 2.8);
    this._animate(dt);
    this._alignToTerrain(dt);
    this.root.position.copy(this.position);
    this._updateCamera(dt);
  }

  _alignToTerrain(dt) {
    if (this.grounded) {
      const slope = this._sampleSlope(this.position.x, this.position.z, this.position.y);
      this.normal.set(-slope.gx, 1, -slope.gz).normalize();
    }
    this._forward.set(Math.sin(this.heading), 0, -Math.cos(this.heading));
    this._forward.addScaledVector(this.normal, -this._forward.dot(this.normal)).normalize();
    if (this._forward.lengthSq() < 1e-6) this._forward.set(0, 0, -1);
    this._right.crossVectors(this._forward, this.normal).normalize();
    this._back.copy(this._forward).negate();
    this._basis.makeBasis(this._right, this.normal, this._back);
    this._targetQuaternion.setFromRotationMatrix(this._basis);
    this.root.quaternion.slerp(this._targetQuaternion, 1 - Math.exp(-12 * Math.max(dt, 0.001)));
  }

  _animate(dt) {
    const speed = clamp(this.speedKmh / 115, 0, 1);
    const steer = this.steer;
    const skid = clamp(this.skid, 0, 1);
    const turnIntensity = clamp(Math.abs(this.turnRate) * (this.speedKmh / 3.6) / G, 0, 1.5);
    const bank = -Math.sign(steer) * clamp(Math.atan(turnIntensity) * 0.58, 0, 0.50);
    const airborne = !this.grounded;
    const tuck = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const pushing = this.keys.has('KeyW');
    const crouch = 0.12 + speed * 0.10 + (tuck ? 0.17 : 0) + (airborne ? 0.08 : 0) + skid * 0.20;
    const bounce = Math.sin(this.time * (5 + speed * 5)) * 0.012 * speed;

    // The upper body counterbalances the skis; a stop lowers the hips and opens the stance.
    this.pelvis.rotation.z = damp(this.pelvis.rotation.z, bank * 0.42, 8, dt);
    this.torso.rotation.z = damp(this.torso.rotation.z, bank * (1 - skid * 0.28), 7, dt);
    this.torso.rotation.x = damp(this.torso.rotation.x, -crouch + (pushing ? -0.045 : 0), 7, dt);
    this.torso.position.y = 0.08 + bounce - this.landingPulse * 0.045 - skid * 0.045;
    this.head.rotation.z = damp(this.head.rotation.z, -bank * 0.42, 8, dt);
    this.head.rotation.x = damp(this.head.rotation.x, 0.03 + speed * 0.025 + skid * 0.035, 7, dt);

    const kneeFlex = 0.28 + speed * 0.20 + (tuck ? 0.22 : 0) + (airborne ? 0.18 : 0) + this.landingPulse * 0.18 + skid * 0.24;
    for (const leg of this.legs) {
      leg.upper.rotation.x = damp(leg.upper.rotation.x, 0.10 + crouch * 0.55 + skid * 0.10, 9, dt);
      leg.lower.rotation.x = damp(leg.lower.rotation.x, -kneeFlex, 9, dt);
    }

    for (const arm of this.arms) {
      const side = arm.side;
      const counterSwing = Math.sin(this.time * (4 + speed * 3) + (side > 0 ? Math.PI : 0)) * 0.035 * speed;
      arm.shoulder.rotation.x = damp(arm.shoulder.rotation.x, 0.25 + crouch * 0.25 + (airborne ? -0.28 : 0) + counterSwing, 8, dt);
      arm.shoulder.rotation.z = damp(arm.shoulder.rotation.z, -side * (0.12 + skid * 0.17) + bank * 0.20, 8, dt);
      arm.elbow.rotation.x = damp(arm.elbow.rotation.x, -0.06 - (tuck ? 0.08 : 0) + (airborne ? -0.12 : 0) - skid * 0.10, 8, dt);
      arm.hand.rotation.x = damp(arm.hand.rotation.x, 0.12 + counterSwing, 8, dt);
      arm.pole.rotation.x = damp(arm.pole.rotation.x, 0.05 + Math.abs(steer) * 0.08 + skid * 0.12, 8, dt);
    }

    // Each ski has its own edge angle, yaw and stance animation. During a hockey
    // stop they spread slightly and yaw into the skid instead of staying rigidly glued.
    for (let i = 0; i < this.skiRigs.length; i++) {
      const side = i === 0 ? -1 : 1;
      const ski = this.skiRigs[i];
      const differentialYaw = steer * (0.045 + speed * 0.012) + side * steer * 0.025;
      const skiYaw = differentialYaw * (1 - skid * 0.45) - steer * skid * 0.085;
      const edgeAngle = bank * 0.30 + side * steer * 0.035 + side * skid * 0.045;
      const foreAft = side * steer * 0.025 + (i === 0 ? -1 : 1) * skid * 0.045;
      ski.rotation.z = damp(ski.rotation.z, edgeAngle, 10, dt);
      ski.rotation.y = damp(ski.rotation.y, skiYaw, 10, dt);
      ski.rotation.x = damp(ski.rotation.x, airborne ? -0.045 : Math.sin(this.time * 7 + side) * 0.008 * speed + skid * 0.025, 8, dt);
      ski.position.x = damp(ski.position.x, side * (0.19 + skid * 0.055), 9, dt);
      ski.position.z = damp(ski.position.z, foreAft, 9, dt);
    }

    this.skier.position.y = bounce + this.landingPulse * 0.035;
  }

  _updateCamera(dt) {
    const yaw = -this.heading + this.cameraYawOffset;
    const horizontal = this.cameraDistance * Math.cos(this.cameraPitch);
    this._cameraTarget.set(this.position.x, this.position.y + 1.08, this.position.z);
    this._cameraDesired.set(
      this.position.x + Math.sin(yaw) * horizontal,
      this.position.y + 1.08 + Math.sin(this.cameraPitch) * this.cameraDistance,
      this.position.z + Math.cos(yaw) * horizontal
    );
    if (!this._cameraLookInitialized) {
      this._cameraLook.copy(this._cameraTarget);
      this.camera.position.copy(this._cameraDesired);
      this._cameraLookInitialized = true;
    } else {
      // Faster follow response prevents a long rubber-band effect, especially at lift speed.
      const followRate = this.liftRide ? 28 : 17;
      const positionAlpha = 1 - Math.exp(-followRate * Math.max(dt, 0));
      const targetAlpha = 1 - Math.exp(-22 * Math.max(dt, 0));
      this.camera.position.lerp(this._cameraDesired, positionAlpha);
      this._cameraLook.lerp(this._cameraTarget, targetAlpha);
    }
    this.camera.lookAt(this._cameraLook);
  }

  stats() {
    if (this.freecam) return 'FREE CAMERA · WASD move · drag to look · F to return';
    if (!this.ready) return 'Waiting for spawn terrain';
    if (this.liftRide) {
      const pose = this.liftSystem?.getRidePose(this.liftRide);
      return `Lift · ${Math.round(this.speedKmh)} km/h · ${pose?.canExit ? 'E to unload' : 'Riding uphill'}`;
    }
    const state = !this.grounded ? 'Airborne' : this.hockeyStopActive ? 'Hockey stop' : this.keys.has('KeyS') ? 'Braking' : Math.abs(this.steer) > 0.05 && this.speedKmh > 5 ? 'Carving' : 'Gliding';
    return `${Math.round(this.speedKmh)} km/h · ${state} · E near lift`;
  }
}
