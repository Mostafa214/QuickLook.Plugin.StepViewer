/**
 * QuickLook CAD Studio v4 - Off-Thread 3D Model Export Worker (ESM -> IIFE)
 * Exports clean-material Three.js geometry to Binary STL (.stl), Wavefront OBJ (.obj),
 * or Binary glTF 2.0 (.glb) using Three.js 0.187.0 JSM exporters.
 * Bundled as IIFE by esbuild into `Assets/dist/workers/exportWorker.js`.
 */

import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

/**
 * Ensure a minimal FileReader shim exists in environments (e.g., Node.js tests)
 * where `Blob` is present but `FileReader` is undefined, as required by Three.js GLTFExporter.
 */
export function ensureFileReaderForGltf() {
  if (typeof globalThis.FileReader === 'function') return;
  class MinimalBlobFileReader {
    constructor() {
      /** @type {any} */
      this.result = null;
      /** @type {((ev?: any) => void)|null} */
      this.onloadend = null;
      /** @type {((ev?: any) => void)|null} */
      this.onload = null;
      /** @type {((ev?: any) => void)|null} */
      this.onerror = null;
    }
    /** @param {Blob} blob */
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = buf;
        if (typeof this.onload === 'function') this.onload({ target: this });
        if (typeof this.onloadend === 'function') this.onloadend({ target: this });
      }).catch((err) => {
        if (typeof this.onerror === 'function') this.onerror(err);
      });
    }
    /** @param {Blob} blob */
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
        const b64 = NodeBuffer ? NodeBuffer.from(buf).toString('base64') : '';
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${b64}`;
        if (typeof this.onload === 'function') this.onload({ target: this });
        if (typeof this.onloadend === 'function') this.onloadend({ target: this });
      }).catch((err) => {
        if (typeof this.onerror === 'function') this.onerror(err);
      });
    }
  }
  /** @type {any} */ (globalThis).FileReader = MinimalBlobFileReader;
}

/** @param {string} text @returns {ArrayBuffer} */
function encodeUtf8ToArrayBuffer(text) {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/**
 * Reconstruct a clean Three.js Group from a serialized export payload.
 * @param {{ name?: string, meshes: any[] }} payload
 */
function reconstructGroupFromPayload(payload) {
  const group = new THREE.Group();
  group.name = (payload && payload.name) || 'CAD_Model';
  /** @type {THREE.BufferGeometry[]} */
  const geoms = [];
  /** @type {THREE.Material[]} */
  const mats = [];

  const list = (payload && Array.isArray(payload.meshes)) ? payload.meshes : [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m || !m.positions || m.positions.length < 9) continue;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    if (m.normals && m.normals.length === m.positions.length) {
      geom.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    } else {
      geom.computeVertexNormals();
    }
    if (m.uvs && m.uvs.length > 0) {
      geom.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    }
    if (m.colors && m.colors.length > 0) {
      geom.setAttribute('color', new THREE.BufferAttribute(m.colors, 3));
    }
    if (m.indices && m.indices.length >= 3) {
      geom.setIndex(new THREE.BufferAttribute(m.indices, 1));
    }
    geoms.push(geom);

    const md = m.material || {};
    const mat = new THREE.MeshStandardMaterial({
      color: typeof md.color === 'number' ? md.color : 0x94a3b8,
      metalness: typeof md.metalness === 'number' ? md.metalness : 0.25,
      roughness: typeof md.roughness === 'number' ? md.roughness : 0.45,
      opacity: typeof md.opacity === 'number' ? md.opacity : 1.0,
      transparent: Boolean(md.transparent),
      side: md.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      emissive: typeof md.emissive === 'number' ? md.emissive : 0x000000,
      vertexColors: Boolean(m.colors && m.colors.length > 0 && md.vertexColors)
    });
    mats.push(mat);

    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = m.name || `Body_${i + 1}`;
    group.add(mesh);
  }

  return {
    group,
    dispose() {
      for (let i = 0; i < geoms.length; i++) geoms[i].dispose();
      for (let i = 0; i < mats.length; i++) mats[i].dispose();
    }
  };
}

/**
 * Serialize a Three.js Group using Three.js r187 exporters into an ArrayBuffer.
 * @param {'stl'|'obj'|'glb'|string} format
 * @param {THREE.Group} exportGroup
 * @returns {Promise<{ format: string, mimeType: string, buffer: ArrayBuffer, byteLength: number }>}
 */
export async function serializeThreeGroup(format, exportGroup) {
  const fmt = String(format || 'stl').trim().toLowerCase();
  if (!exportGroup || !exportGroup.children || exportGroup.children.length === 0) {
    throw new Error('No visible 3D mesh geometry to export');
  }

  if (fmt === 'stl') {
    const exporter = new STLExporter();
    const result = exporter.parse(exportGroup, { binary: true });
    let buffer;
    if (result instanceof DataView) {
      buffer = result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength);
    } else if (result instanceof ArrayBuffer) {
      buffer = result;
    } else {
      buffer = encodeUtf8ToArrayBuffer(String(result));
    }
    return { format: 'stl', mimeType: 'model/stl', buffer, byteLength: buffer.byteLength };
  }

  if (fmt === 'obj') {
    const exporter = new OBJExporter();
    const text = exporter.parse(exportGroup);
    const buffer = encodeUtf8ToArrayBuffer(text);
    return { format: 'obj', mimeType: 'text/plain', buffer, byteLength: buffer.byteLength };
  }

  if (fmt === 'glb') {
    ensureFileReaderForGltf();
    const exporter = new GLTFExporter();
    // Scale mm -> metres on glTF export for Khronos glTF 2.0 compliance
    exportGroup.scale.set(0.001, 0.001, 0.001);
    exportGroup.updateMatrixWorld(true);

    const gltfBuffer = await new Promise((resolve, reject) => {
      exporter.parse(
        exportGroup,
        (res) => resolve(res),
        (err) => reject(err instanceof Error ? err : new Error(String(err || 'GLTFExporter failed'))),
        { binary: true }
      );
    });

    if (!(gltfBuffer instanceof ArrayBuffer) && Object.prototype.toString.call(gltfBuffer) !== '[object ArrayBuffer]') {
      throw new Error('GLTFExporter did not return a binary ArrayBuffer');
    }
    return {
      format: 'glb',
      mimeType: 'model/gltf-binary',
      buffer: gltfBuffer,
      byteLength: gltfBuffer.byteLength
    };
  }

  throw new Error(`Unsupported export format: ${fmt}`);
}

/**
 * Serialize a transferred export payload off-thread.
 * @param {string} format
 * @param {{ name?: string, meshes: any[] }} payload
 */
export async function serializeExportPayload(format, payload) {
  const rebuilt = reconstructGroupFromPayload(payload);
  try {
    return await serializeThreeGroup(format, rebuilt.group);
  } finally {
    rebuilt.dispose();
  }
}

// Register Web Worker handler when running inside a WorkerGlobalScope
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = async function (ev) {
    const msg = ev && ev.data;
    if (!msg || msg.type !== 'EXPORT_MODEL') return;
    try {
      const result = await serializeExportPayload(msg.format, msg.payload);
      self.postMessage(
        {
          id: msg.id,
          ok: true,
          format: result.format,
          mimeType: result.mimeType,
          buffer: result.buffer,
          byteLength: result.byteLength
        },
        [result.buffer]
      );
    } catch (err) {
      self.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  };
}
