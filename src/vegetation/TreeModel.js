// Four GLB tree models feed the existing four-level InstancedMesh LOD system.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const LOD_FILES = [
  'meadows_trees_lod0.glb',
  'meadows_trees_lod1.glb',
  'meadows_trees_lod2.glb',
  'meadows_trees_lod3.glb'
];

function collectTreeModel(gltf, name) {
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  const materials = [];
  gltf.scene.traverse(object => {
    if (!object.isMesh || !object.geometry?.attributes?.position) return;
    const geometry = object.geometry.clone();
    geometry.applyMatrix4(object.matrixWorld);
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const sourceMaterials = Array.isArray(object.material) ? object.material : [object.material];
    const materialIndices = sourceMaterials.map(material => {
      let index = materials.indexOf(material);
      if (index < 0) {
        index = materials.length;
        materials.push(material);
      }
      return index;
    });
    if (geometry.groups.length === 0) {
      geometry.clearGroups();
      geometry.addGroup(0, geometry.index ? geometry.index.count : geometry.attributes.position.count, materialIndices[0] || 0);
    } else {
      for (const group of geometry.groups) group.materialIndex = materialIndices[group.materialIndex] ?? materialIndices[0] ?? 0;
    }
    parts.push(geometry);
  });
  if (!parts.length) throw new Error(name + ' contains no renderable meshes');
  const merged = mergeGeometries(parts, true);
  for (const part of parts) part.dispose();
  if (!merged) throw new Error('Could not combine mesh parts in ' + name);

  // Normalize the source asset to the unit-tree dimensions expected by TreeField's
  // existing per-instance scale: width 1, height 1, base at y=0.
  merged.computeBoundingBox();
  const bounds = merged.boundingBox;
  const height = Math.max(1e-6, bounds.max.y - bounds.min.y);
  const width = Math.max(1e-6, bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z);
  const scale = 1 / height;
  merged.scale(scale, scale, scale);
  merged.translate(-(bounds.min.x + bounds.max.x) * 0.5 * scale, -bounds.min.y * scale, -(bounds.min.z + bounds.max.z) * 0.5 * scale);
  merged.computeBoundingSphere();

  const safeMaterials = materials.map(material => {
    const clone = material.clone();
    clone.side = THREE.DoubleSide;
    clone.vertexColors = Boolean(merged.attributes.color);
    return clone;
  });
  return { geometry: merged, material: safeMaterials };
}

export async function loadTreeLodModels() {
  const loader = new GLTFLoader();
  const base = import.meta.env.BASE_URL || './';
  const loaded = await Promise.all(LOD_FILES.map(async (file, index) => {
    const gltf = await loader.loadAsync(base + 'assets/' + file);
    return collectTreeModel(gltf, 'tree LOD ' + index);
  }));
  return {
    geometries: loaded.map(item => item.geometry),
    materials: loaded.map(item => item.material)
  };
}
