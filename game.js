import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { SSAOPass } from "three/addons/postprocessing/SSAOPass.js";
import { SSRPass } from "three/addons/postprocessing/SSRPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { AfterimagePass } from "three/addons/postprocessing/AfterimagePass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { FXAAShader } from "three/addons/shaders/FXAAShader.js";
import { GammaCorrectionShader } from "three/addons/shaders/GammaCorrectionShader.js";
import { Reflector } from "three/addons/objects/Reflector.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const sceneHost = $("scene");
  const TAU = Math.PI * 2;
  const ROAD_WIDTH = 10.5;
  const TRACK_SAMPLES = 1400;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (min, max) => min + Math.random() * (max - min);
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xb7c8d1);
  scene.fog = new THREE.FogExp2(0xaebfc7, 0.00155);
  const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 850);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.7));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  sceneHost.appendChild(renderer.domElement);

  function makeWinterHDRI() {
    const width = 256, height = 128;
    const pixels = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      const v = y / (height - 1);
      const horizon = smoothstep(.14, .72, v);
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const cloud = Math.sin(u * 27 + v * 11) * Math.sin(v * 19 - u * 9) * .035;
        const sunDx = Math.min(Math.abs(u - .23), 1 - Math.abs(u - .23));
        const sunDy = v - .27;
        const sunGlow = Math.exp(-((sunDx * sunDx) / .0018 + (sunDy * sunDy) / .008)) * 2.6;
        const sunCore = Math.exp(-((sunDx * sunDx) / .000035 + (sunDy * sunDy) / .00016)) * 12;
        const i = (y * width + x) * 4;
        pixels[i] = lerp(.42, .78, horizon) + cloud + sunGlow + sunCore;
        pixels[i + 1] = lerp(.57, .84, horizon) + cloud + sunGlow * .96 + sunCore * .94;
        pixels[i + 2] = lerp(.76, .9, horizon) + cloud + sunGlow * .88 + sunCore * .78;
        pixels[i + 3] = 1;
      }
    }
    const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.FloatType);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.colorSpace = THREE.LinearSRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return texture;
  }
  const winterHDRI = makeWinterHDRI();
  scene.background = winterHDRI;
  scene.environment = winterHDRI;

  function addFresnelRim(material, colorHex, strength) {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.frostRimColor = { value: new THREE.Color(colorHex) };
      shader.uniforms.frostRimStrength = { value: strength };
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <common>",
        "#include <common>\nuniform vec3 frostRimColor;\nuniform float frostRimStrength;"
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        float frostRim = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.0);
        totalEmissiveRadiance += frostRimColor * frostRim * frostRimStrength;`
      );
    };
    material.customProgramCacheKey = () => `frost-rim-${colorHex}-${strength}`;
  }

  scene.add(new THREE.HemisphereLight(0xe4f1f5, 0x59616a, 1.9));
  const sun = new THREE.DirectionalLight(0xfff3df, 2.25);
  sun.position.set(-85, 115, 70);
  sun.castShadow = true;
  sun.shadow.autoUpdate = false;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -155;
  sun.shadow.camera.right = 155;
  sun.shadow.camera.top = 155;
  sun.shadow.camera.bottom = -155;
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius = 5;
  scene.add(sun);

  function terrainHeight(x, z) {
    return Math.sin(x * .022 + z * .018) * .09
      + Math.cos(z * .027 - x * .013) * .065
      + Math.sin(x * .061 + z * .047) * .025
      + Math.sin(x * .19 + z * .31) * .025
      + Math.cos(z * .37 - x * .23) * .014
      + Math.sin(x * .73 + z * .61) * .006;
  }

  const routeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(24, 0, -30),
    new THREE.Vector3(68, 0, -47),
    new THREE.Vector3(103, 0, -19),
    new THREE.Vector3(80, 0, 22),
    new THREE.Vector3(112, 0, 64),
    new THREE.Vector3(78, 0, 100),
    new THREE.Vector3(32, 0, 82),
    new THREE.Vector3(-4, 0, 118),
    new THREE.Vector3(-48, 0, 85),
    new THREE.Vector3(-72, 0, 42),
    new THREE.Vector3(-105, 0, 12),
    new THREE.Vector3(-79, 0, -29),
    new THREE.Vector3(-47, 0, -69),
    new THREE.Vector3(-8, 0, -62)
  ], true, "catmullrom", 0.32);
  const routeLength = routeCurve.getLength();
  const trackPoints = [];
  for (let i = 0; i <= TRACK_SAMPLES; i++) {
    const u = i / TRACK_SAMPLES;
    const p = routeCurve.getPointAt(u);
    p.y = terrainHeight(p.x, p.z);
    const t = routeCurve.getTangentAt(u);
    t.y = 0;
    t.normalize();
    trackPoints.push({ u, p, t, right: new THREE.Vector3(t.z, 0, -t.x) });
  }

  function routeSample(u) {
    const wrapped = ((u % 1) + 1) % 1;
    const index = wrapped * TRACK_SAMPLES;
    const lo = Math.floor(index);
    const frac = index - lo;
    const a = trackPoints[lo];
    const b = trackPoints[lo + 1];
    return {
      p: a.p.clone().lerp(b.p, frac),
      t: a.t.clone().lerp(b.t, frac).normalize(),
      right: a.right.clone().lerp(b.right, frac).normalize()
    };
  }

  function closestTrack(position) {
    let bestDist = Infinity;
    let best = trackPoints[0];
    let bestIndex = 0;
    for (let i = 0; i < TRACK_SAMPLES; i++) {
      const point = trackPoints[i];
      const dx = position.x - point.p.x;
      const dz = position.z - point.p.z;
      const d = dx * dx + dz * dz;
      if (d < bestDist) {
        bestDist = d;
        best = point;
        bestIndex = i;
      }
    }
    const offX = position.x - best.p.x;
    const offZ = position.z - best.p.z;
    return {
      point: best.p,
      tangent: best.t,
      right: best.right,
      lateral: offX * best.right.x + offZ * best.right.z,
      distance: Math.sqrt(bestDist),
      progress: bestIndex / TRACK_SAMPLES
    };
  }

  function makeNoiseField(sizeX, sizeY, seed) {
    let value = seed >>> 0;
    const values = new Float32Array(sizeX * sizeY);
    for (let i = 0; i < values.length; i++) {
      value = (value * 1664525 + 1013904223) >>> 0;
      values[i] = value / 4294967296;
    }
    return (u, v) => {
      const fx = u * sizeX, fy = v * sizeY;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const ix = ((x0 % sizeX) + sizeX) % sizeX, iy = ((y0 % sizeY) + sizeY) % sizeY;
      const ix1 = (ix + 1) % sizeX, iy1 = (iy + 1) % sizeY;
      const a = lerp(values[iy * sizeX + ix], values[iy * sizeX + ix1], sx);
      const b = lerp(values[iy1 * sizeX + ix], values[iy1 * sizeX + ix1], sx);
      return lerp(a, b, sy);
    };
  }

  function createSurfaceMaps(kind, width, height, repeatX, repeatY) {
    const roadAspect = kind === "road" ? routeLength / ROAD_WIDTH : 1;
    const scales = kind === "road" ? [4, 8, 16, 26] : [4, 16, 64, 256];
    const seeds = kind === "road" ? [173, 971, 239, 617] : [491, 127, 881, 311];
    const fields = scales.map((scale, i) => makeNoiseField(
      scale,
      Math.max(2, Math.round(scale * roadAspect)),
      seeds[i]
    ));
    const mapCanvas = document.createElement("canvas");
    const bumpCanvas = document.createElement("canvas");
    const normalCanvas = document.createElement("canvas");
    const roughnessCanvas = document.createElement("canvas");
    const aoCanvas = document.createElement("canvas");
    [mapCanvas, bumpCanvas, normalCanvas, roughnessCanvas, aoCanvas].forEach((canvas) => {
      canvas.width = width;
      canvas.height = height;
    });
    const image = mapCanvas.getContext("2d").createImageData(width, height);
    const bumpImage = bumpCanvas.getContext("2d").createImageData(width, height);
    const roughnessImage = roughnessCanvas.getContext("2d").createImageData(width, height);
    const aoImage = aoCanvas.getContext("2d").createImageData(width, height);
    const heights = new Float32Array(width * height);

    for (let y = 0; y < height; y++) {
      const v = y / height;
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const i = y * width + x;
        const n0 = fields[0](u, v);
        const n1 = fields[1](u, v);
        const n2 = fields[2](u, v);
        const grain = fields[3](u, v);
        const detail = (n0 * .38 + n1 * .3 + n2 * .2 + grain * .12);
        let snow, mud;
        if (kind === "road") {
          const edgeSnow = smoothstep(.73, .98, Math.abs(u * 2 - 1)) * .94;
          const shadedDrift = smoothstep(.68, .86, n0 * .58 + n1 * .42)
            * (.22 + .48 * Math.max(0, Math.sin(v * TAU * 7 + .8)));
          const shadedZone = Math.max(progressPatch(v, .37, .09), progressPatch(v, .64, .095)) * .78;
          snow = clamp(Math.max(edgeSnow, shadedDrift, shadedZone), 0, .96);
          const mudPatch = Math.max(
            1 - smoothstep(.018, .068, Math.min(Math.abs(v - .17), 1 - Math.abs(v - .17))),
            1 - smoothstep(.022, .074, Math.min(Math.abs(v - .48), 1 - Math.abs(v - .48))),
            1 - smoothstep(.02, .07, Math.min(Math.abs(v - .75), 1 - Math.abs(v - .75)))
          );
          mud = clamp(Math.max(mudPatch * .78, smoothstep(.68, .88, n0 * .55 + n1 * .45) * .36) * (1 - snow * .86), 0, .9);
        } else {
          snow = clamp(smoothstep(.28, .72, n0 * .56 + n1 * .44) * .92, .12, .95);
          mud = clamp((1 - snow) * smoothstep(.57, .86, n1 * .6 + n2 * .4), 0, .82);
        }
        const grit = (grain - .5) * 42 + (n2 - .5) * 23;
        const dirtColor = [112 + grit, 96 + grit * .88, 76 + grit * .68];
        const mudColor = [48 + grit * .5, 39 + grit * .42, 31 + grit * .34];
        const snowColor = [207 + grit * .42, 220 + grit * .4, 229 + grit * .36];
        mud = Math.min(mud, 1 - snow);
        const dryWeight = 1 - snow - mud;
        const r = dirtColor[0] * dryWeight + mudColor[0] * mud + snowColor[0] * snow;
        const g = dirtColor[1] * dryWeight + mudColor[1] * mud + snowColor[1] * snow;
        const b = dirtColor[2] * dryWeight + mudColor[2] * mud + snowColor[2] * snow;
        const pixel = i * 4;
        image.data[pixel] = clamp(Math.round(r), 0, 255);
        image.data[pixel + 1] = clamp(Math.round(g), 0, 255);
        image.data[pixel + 2] = clamp(Math.round(b), 0, 255);
        image.data[pixel + 3] = 255;

        const ridge = kind === "road" ? Math.sin(u * TAU * 2 + v * TAU * 6 + n1 * 2) * .012 : 0;
        heights[i] = clamp(.32 + detail * .34 + snow * (.12 + ridge) - mud * .11, 0, 1);
        const bump = Math.round(heights[i] * 255);
        bumpImage.data[pixel] = bump;
        bumpImage.data[pixel + 1] = bump;
        bumpImage.data[pixel + 2] = bump;
        bumpImage.data[pixel + 3] = 255;

        const roughness = clamp(lerp(.9, .24, mud) * (1 - snow) + .93 * snow, .2, .96);
        const roughPixel = Math.round(roughness * 255);
        roughnessImage.data[pixel] = roughPixel;
        roughnessImage.data[pixel + 1] = roughPixel;
        roughnessImage.data[pixel + 2] = roughPixel;
        roughnessImage.data[pixel + 3] = 255;
        const occlusion = Math.round(clamp(.98 - mud * .16 - Math.max(0, .48 - heights[i]) * .16, .62, 1) * 255);
        aoImage.data[pixel] = occlusion;
        aoImage.data[pixel + 1] = occlusion;
        aoImage.data[pixel + 2] = occlusion;
        aoImage.data[pixel + 3] = 255;
      }
    }
    mapCanvas.getContext("2d").putImageData(image, 0, 0);
    bumpCanvas.getContext("2d").putImageData(bumpImage, 0, 0);
    roughnessCanvas.getContext("2d").putImageData(roughnessImage, 0, 0);
    aoCanvas.getContext("2d").putImageData(aoImage, 0, 0);

    const normalImage = normalCanvas.getContext("2d").createImageData(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const left = heights[y * width + (x + width - 1) % width];
        const right = heights[y * width + (x + 1) % width];
        const up = heights[((y + height - 1) % height) * width + x];
        const down = heights[((y + 1) % height) * width + x];
        let nx = (left - right) * 3.2;
        let ny = (up - down) * 3.2;
        const inverseLength = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        nx *= inverseLength;
        ny *= inverseLength;
        const pixel = i * 4;
        normalImage.data[pixel] = Math.round((nx * .5 + .5) * 255);
        normalImage.data[pixel + 1] = Math.round((ny * .5 + .5) * 255);
        normalImage.data[pixel + 2] = Math.round((inverseLength * .5 + .5) * 255);
        normalImage.data[pixel + 3] = 255;
      }
    }
    normalCanvas.getContext("2d").putImageData(normalImage, 0, 0);

    function canvasTexture(canvas, colorSpace = THREE.NoColorSpace) {
      const texture = new THREE.CanvasTexture(canvas);
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(repeatX, repeatY);
      texture.colorSpace = colorSpace;
      texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      return texture;
    }
    const maps = {
      mapCanvas, bumpCanvas, normalCanvas, roughnessCanvas, aoCanvas,
      mapCtx: mapCanvas.getContext("2d"),
      bumpCtx: bumpCanvas.getContext("2d"),
      roughnessCtx: roughnessCanvas.getContext("2d"),
      map: canvasTexture(mapCanvas, THREE.SRGBColorSpace),
      bumpMap: canvasTexture(bumpCanvas),
      normalMap: canvasTexture(normalCanvas),
      roughnessMap: canvasTexture(roughnessCanvas),
      aoMap: canvasTexture(aoCanvas)
    };
    return maps;
  }

  function progressPatch(progress, center, width) {
    const distance = Math.min(Math.abs(progress - center), 1 - Math.abs(progress - center));
    return 1 - smoothstep(width * .5, width, distance);
  }

  function roadRelief(lateral, progress, x, z) {
    const rutLeft = Math.exp(-Math.pow((lateral + .94) / .3, 2));
    const rutRight = Math.exp(-Math.pow((lateral - .94) / .3, 2));
    const ruts = -.032 * (rutLeft + rutRight);
    const rutShoulders = .009 * (
      Math.exp(-Math.pow((Math.abs(lateral) - 1.34) / .16, 2))
    );
    const corrugation = Math.sin(x * .71 + z * .43) * .012
      + Math.cos(z * .91 - x * .37) * .008
      + Math.sin(x * 1.7 + z * .21) * .003;
    const puddleDip = Math.max(
      progressPatch(progress, .105, .055),
      progressPatch(progress, .284, .06),
      progressPatch(progress, .498, .055),
      progressPatch(progress, .723, .065),
      progressPatch(progress, .884, .055)
    ) * .023;
    return clamp(ruts + rutShoulders + corrugation - puddleDip, -.052, .035);
  }

  function roadHeightAt(x, z, lateral, progress) {
    return terrainHeight(x, z) + .065 + roadRelief(lateral, progress, x, z);
  }

  const groundSurfaceMaps = createSurfaceMaps("ground", 512, 512, 62, 62);
  const roadSurfaceMaps = createSurfaceMaps("road", 512, 2048, 1, 1);
  const groundGeometry = new THREE.PlaneGeometry(760, 760, 220, 220);
  const groundPosition = groundGeometry.attributes.position;
  for (let i = 0; i < groundPosition.count; i++) {
    groundPosition.setZ(i, terrainHeight(groundPosition.getX(i), -groundPosition.getY(i)) - .13);
  }
  groundGeometry.computeVertexNormals();
  groundGeometry.setAttribute("uv2", groundGeometry.attributes.uv.clone());
  const ground = new THREE.Mesh(
    groundGeometry,
    new THREE.MeshStandardMaterial({
      map: groundSurfaceMaps.map,
      bumpMap: groundSurfaceMaps.bumpMap,
      bumpScale: .075,
      normalMap: groundSurfaceMaps.normalMap,
      normalScale: new THREE.Vector2(.3, .3),
      roughnessMap: groundSurfaceMaps.roughnessMap,
      aoMap: groundSurfaceMaps.aoMap,
      aoMapIntensity: .65,
      roughness: .92,
      color: 0xffffff
    })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = 0;
  ground.receiveShadow = true;
  scene.add(ground);

  const roadTextureData = {
    ...roadSurfaceMaps,
    canvas: roadSurfaceMaps.mapCanvas,
    ctx: roadSurfaceMaps.mapCtx,
    texture: roadSurfaceMaps.map
  };
  const roadPositions = [];
  const roadUvs = [];
  const roadIndices = [];
  const ROAD_CROSS_SEGMENTS = 8;
  for (let i = 0; i <= TRACK_SAMPLES; i++) {
    const { p, right } = trackPoints[i];
    const progress = i / TRACK_SAMPLES;
    for (let cross = 0; cross <= ROAD_CROSS_SEGMENTS; cross++) {
      const lateral = (cross / ROAD_CROSS_SEGMENTS - .5) * ROAD_WIDTH;
      const x = p.x + right.x * lateral;
      const z = p.z + right.z * lateral;
      roadPositions.push(x, roadHeightAt(x, z, lateral, progress), z);
      roadUvs.push(cross / ROAD_CROSS_SEGMENTS, progress);
    }
    if (i < TRACK_SAMPLES) {
      const row = ROAD_CROSS_SEGMENTS + 1;
      for (let cross = 0; cross < ROAD_CROSS_SEGMENTS; cross++) {
        const a = i * row + cross;
        const b = a + row;
        roadIndices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
  const roadGeometry = new THREE.BufferGeometry();
  roadGeometry.setAttribute("position", new THREE.Float32BufferAttribute(roadPositions, 3));
  roadGeometry.setAttribute("uv", new THREE.Float32BufferAttribute(roadUvs, 2));
  roadGeometry.setAttribute("uv2", new THREE.Float32BufferAttribute(roadUvs, 2));
  roadGeometry.setIndex(roadIndices);
  roadGeometry.computeVertexNormals();
  const road = new THREE.Mesh(roadGeometry, new THREE.MeshStandardMaterial({
    map: roadTextureData.texture,
    bumpMap: roadTextureData.bumpMap,
    bumpScale: .035,
    normalMap: roadTextureData.normalMap,
    normalScale: new THREE.Vector2(.24, .24),
    roughnessMap: roadSurfaceMaps.roughnessMap,
    aoMap: roadSurfaceMaps.aoMap,
    aoMapIntensity: .8,
    roughness: .88,
    metalness: 0.01,
    side: THREE.DoubleSide
  }));
  road.receiveShadow = true;
  road.castShadow = false;
  scene.add(road);

  function makeEdgeMesh(side, color) {
    const positions = [], indices = [];
    for (let i = 0; i <= TRACK_SAMPLES; i++) {
      const { p, right } = trackPoints[i];
      const inner = ROAD_WIDTH / 2 + 0.25;
      const outer = inner + 1.5;
      for (const distance of [inner, outer]) {
        const x = p.x + right.x * distance * side;
        const z = p.z + right.z * distance * side;
        positions.push(x, terrainHeight(x, z) + .02, z);
      }
      if (i < TRACK_SAMPLES) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 1, side: THREE.DoubleSide }));
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  makeEdgeMesh(-1, 0xdce5e8);
  makeEdgeMesh(1, 0xdce5e8);

  const puddleSpecs = [
    { u: .105, side: -.9, size: [1.5, 3.5] },
    { u: .284, side: 1.2, size: [1.8, 4.1] },
    { u: .498, side: -.6, size: [1.55, 3.2] },
    { u: .723, side: .8, size: [2, 4.4] },
    { u: .884, side: -1.1, size: [1.6, 3.6] }
  ];
  const puddles = [];
  function makeCausticTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d");
    for (let line = 0; line < 18; line++) {
      ctx.beginPath();
      ctx.strokeStyle = `rgba(214,246,252,${rand(.12,.32)})`;
      ctx.lineWidth = rand(.7, 1.8);
      const baseY = rand(0, 128);
      for (let x = 0; x <= 128; x += 4) {
        const y = baseY + Math.sin(x * .095 + line * 1.8) * 4
          + Math.sin(x * .043 - line) * 7;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2, 2);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }
  const causticTexture = makeCausticTexture();
  const waterMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x9ab6c0, roughness: 0.14, metalness: 0.3, clearcoat: 0.95, clearcoatRoughness: 0.1,
    emissive: 0x42616a, emissiveMap: causticTexture, emissiveIntensity: .22,
    transparent: true, opacity: 0.82, side: THREE.DoubleSide
  });
  addFresnelRim(waterMaterial, 0x9cdce9, .38);
  const rippleMaterial = new THREE.MeshBasicMaterial({ color: 0xe0f0f4, transparent: true, opacity: 0.3, side: THREE.DoubleSide });
  for (const spec of puddleSpecs) {
    const sample = routeSample(spec.u);
    const position = sample.p.clone().addScaledVector(sample.right, spec.side);
    const planar = puddles.length === 0;
    const waterGeometry = new THREE.CircleGeometry(1, 32);
    const water = planar
      ? new Reflector(waterGeometry, { color: 0x9bbac4, textureWidth: 256, textureHeight: 256, multisample: 0, clipBias: .002 })
      : new THREE.Mesh(waterGeometry, waterMaterial);
    water.rotation.x = -Math.PI / 2;
    water.rotation.z = -Math.atan2(sample.t.x, sample.t.z);
    water.position.set(position.x, roadHeightAt(position.x, position.z, spec.side, spec.u) + .012, position.z);
    water.scale.set(spec.size[0], spec.size[1], 1);
    scene.add(water);
    const rings = [];
    for (let r = 0; r < 2; r++) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(.78 + r * .31, .8 + r * .31, 40), rippleMaterial.clone());
      ring.rotation.x = -Math.PI / 2;
      ring.rotation.z = water.rotation.z;
      ring.position.copy(water.position).add(new THREE.Vector3(0, .018 + r * .002, 0));
      ring.scale.set(spec.size[0], spec.size[1], 1);
      scene.add(ring);
      rings.push(ring);
    }
    puddles.push({ position, radiusX: spec.size[0], radiusZ: spec.size[1], water, rings, planar });
  }

  function scatterForest() {
    const pines = [];
    const broadleaf = [];
    let attempts = 0;
    while (pines.length + broadleaf.length < 1450 && attempts < 13000) {
      attempts++;
      const x = rand(-280, 280);
      const z = rand(-270, 270);
      const pos = new THREE.Vector3(x, 0, z);
      if (closestTrack(pos).distance < rand(13, 19)) continue;
      if (x * x / (285 * 285) + z * z / (275 * 275) > 1) continue;
      const size = rand(.72, 1.65);
      if (Math.random() < .72) pines.push({ x, z, size, rotation: rand(0, TAU) });
      else broadleaf.push({ x, z, size: size * 1.08, rotation: rand(0, TAU) });
    }

    const barkCanvas = document.createElement("canvas");
    barkCanvas.width = 128;
    barkCanvas.height = 256;
    const barkCtx = barkCanvas.getContext("2d");
    barkCtx.fillStyle = "#5c5b58";
    barkCtx.fillRect(0, 0, 128, 256);
    for (let i = 0; i < 170; i++) {
      const barkTone = Math.floor(rand(50, 130));
      barkCtx.strokeStyle = `rgba(${barkTone},${barkTone},${barkTone + 3},${rand(.12,.52)})`;
      barkCtx.lineWidth = rand(.5, 3);
      barkCtx.beginPath();
      const x = rand(0, 128);
      barkCtx.moveTo(x, 0);
      barkCtx.bezierCurveTo(x + rand(-14, 14), 78, x + rand(-12, 12), 176, x + rand(-8, 8), 256);
      barkCtx.stroke();
    }
    const barkTexture = new THREE.CanvasTexture(barkCanvas);
    barkTexture.wrapS = barkTexture.wrapT = THREE.RepeatWrapping;
    barkTexture.repeat.set(1, 2);
    barkTexture.colorSpace = THREE.SRGBColorSpace;

    const leafCanvas = document.createElement("canvas");
    leafCanvas.width = leafCanvas.height = 128;
    const leafCtx = leafCanvas.getContext("2d");
    leafCtx.fillStyle = "#40534d";
    leafCtx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 850; i++) {
      const green = Math.floor(rand(55, 112));
      leafCtx.fillStyle = `rgba(${Math.floor(green * .8)},${green},${Math.floor(green * .94)},${rand(.12,.62)})`;
      leafCtx.beginPath();
      const x = rand(0, 128), y = rand(0, 128), r = rand(1, 4);
      leafCtx.ellipse(x, y, r * 1.8, r * .65, rand(-1, 1), 0, TAU);
      leafCtx.fill();
    }
    for (let i = 0; i < 260; i++) {
      leafCtx.fillStyle = `rgba(228,238,241,${rand(.22,.7)})`;
      leafCtx.beginPath();
      const x = rand(0, 128), y = rand(0, 128), r = rand(.8, 3.2);
      leafCtx.ellipse(x, y, r * 1.7, r * .55, rand(-1, 1), 0, TAU);
      leafCtx.fill();
    }
    const leafTexture = new THREE.CanvasTexture(leafCanvas);
    leafTexture.wrapS = leafTexture.wrapT = THREE.RepeatWrapping;
    leafTexture.repeat.set(2, 2);
    leafTexture.colorSpace = THREE.SRGBColorSpace;

    const trunkGeometry = new THREE.CylinderGeometry(.25, .43, 7.6, 7);
    trunkGeometry.translate(0, 3.8, 0);
    const trunkMaterial = new THREE.MeshStandardMaterial({
      color: 0xd2b99a,
      map: barkTexture,
      normalMap: groundSurfaceMaps.normalMap,
      normalScale: new THREE.Vector2(.22, .32),
      roughnessMap: groundSurfaceMaps.roughnessMap,
      roughness: 1
    });
    const pineTrunk = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, pines.length);
    const pineRadii = [3.15, 2.62, 2.05, 1.45];
    const pineHeights = [4.7, 4.1, 3.65, 3.2];
    const pineBases = [2.1, 3.3, 4.6, 5.8];
    const pineLayers = [0, 1, 2, 3].map((layer) => {
      const radius = pineRadii[layer];
      const height = pineHeights[layer];
      const geometry = new THREE.ConeGeometry(radius, height, 7, 1);
      geometry.translate(0, pineBases[layer] + height * .5, 0);
      const colors = [0x50645f, 0x62736f, 0x7b8b89, 0xa5b5b8];
      return new THREE.InstancedMesh(geometry, new THREE.MeshPhysicalMaterial({
        color: colors[layer],
        map: leafTexture,
        normalMap: groundSurfaceMaps.normalMap,
        normalScale: new THREE.Vector2(.12, .12),
        roughness: .95,
        sheen: .4,
        sheenColor: 0xb5d1d9,
        sheenRoughness: .9,
        thickness: .18,
        attenuationColor: 0xdcebf0,
        attenuationDistance: 2
      }), pines.length);
    });
    const pineSnowCaps = [0, 1, 2, 3].map((layer) => {
      const height = pineHeights[layer] * .4;
      const radius = pineRadii[layer] * .42;
      const geometry = new THREE.ConeGeometry(radius, height, 8, 1);
      geometry.translate(0, pineBases[layer] + pineHeights[layer] - height * .5, 0);
      return new THREE.InstancedMesh(
        geometry, new THREE.MeshStandardMaterial({ color: 0xe1e9eb, roughness: .95 }), pines.length
      );
    });
    const broadTrunkGeometry = new THREE.CylinderGeometry(.22, .46, 6.3, 7);
    broadTrunkGeometry.translate(0, 3.15, 0);
    const broadTrunk = new THREE.InstancedMesh(broadTrunkGeometry, trunkMaterial, broadleaf.length);
    const crownGeometries = [
      new THREE.SphereGeometry(2.7, 8, 6),
      new THREE.SphereGeometry(2.35, 8, 6),
      new THREE.SphereGeometry(2.1, 8, 6)
    ];
    crownGeometries[0].translate(-1.25, 6.2, 0);
    crownGeometries[1].translate(1.2, 6.45, -.3);
    crownGeometries[2].translate(0, 7.3, .65);
    const crownMeshes = crownGeometries.map((geometry, i) => new THREE.InstancedMesh(
      geometry, new THREE.MeshPhysicalMaterial({
        color: [0x66746f, 0x788681, 0x87938f][i],
        map: leafTexture,
        normalMap: groundSurfaceMaps.normalMap,
        normalScale: new THREE.Vector2(.12, .12),
        roughness: .95,
        sheen: .45,
        sheenColor: 0xc7dce1,
        sheenRoughness: .92,
        thickness: .24,
        attenuationColor: 0xe1edf0,
        attenuationDistance: 2
      }), broadleaf.length
    ));
    const dummy = new THREE.Object3D();
    function setInstance(mesh, i, tree) {
      dummy.position.set(tree.x, terrainHeight(tree.x, tree.z), tree.z);
      dummy.rotation.set(0, tree.rotation, 0);
      dummy.scale.setScalar(tree.size);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    pines.forEach((tree, i) => {
      setInstance(pineTrunk, i, tree);
      pineLayers.forEach((mesh) => setInstance(mesh, i, tree));
      pineSnowCaps.forEach((mesh) => setInstance(mesh, i, tree));
    });
    broadleaf.forEach((tree, i) => {
      setInstance(broadTrunk, i, tree);
      crownMeshes.forEach((mesh) => setInstance(mesh, i, tree));
    });
    const forestMeshes = [pineTrunk, ...pineLayers, ...pineSnowCaps, broadTrunk, ...crownMeshes];
    forestMeshes.forEach((mesh) => { mesh.castShadow = true; mesh.receiveShadow = true; scene.add(mesh); });

    const bushGeometry = new THREE.DodecahedronGeometry(1, 1);
    const bushMesh = new THREE.InstancedMesh(bushGeometry, new THREE.MeshStandardMaterial({ color: 0x8f9c98, map: leafTexture, roughness: 1 }), 1150);
    const fernMesh = new THREE.InstancedMesh(new THREE.ConeGeometry(.7, 1.25, 5), new THREE.MeshStandardMaterial({ color: 0xb6c1c2, roughness: 1 }), 1050);
    const rockMesh = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0x939da0, roughness: 1 }), 430);
    const logMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(.18, .22, 2.8, 7), new THREE.MeshStandardMaterial({ color: 0x666563, roughness: 1 }), 115);
    function placeDetails(mesh, count, minRadius, maxRadius, yOffset, randomTurn, scaleFn) {
      let index = 0, tries = 0;
      while (index < count && tries < count * 5) {
        tries++;
        const x = rand(-260, 260), z = rand(-250, 250);
        const sample = closestTrack(new THREE.Vector3(x, 0, z));
        if (sample.distance < minRadius || sample.distance > maxRadius) continue;
        dummy.position.set(x, terrainHeight(x, z) + yOffset, z);
        dummy.rotation.set(0, rand(0, randomTurn), rand(-.15, .15));
        const scale = scaleFn();
        dummy.scale.set(scale[0], scale[1], scale[2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(index++, dummy.matrix);
      }
      mesh.count = index;
    }
    placeDetails(bushMesh, 1150, 8, 85, .05, TAU, () => [rand(.8, 2), rand(.5, 1.3), rand(.8, 2)]);
    placeDetails(fernMesh, 1050, 6, 48, .42, TAU, () => [rand(.55, 1.4), rand(.65, 1.55), rand(.55, 1.4)]);
    placeDetails(rockMesh, 430, 8, 70, .45, TAU, () => [rand(.4, 1.8), rand(.3, 1.1), rand(.4, 1.6)]);
    placeDetails(logMesh, 115, 9, 58, .35, TAU, () => [rand(.7, 1.6), rand(.7, 1.6), rand(.7, 1.6)]);
    [bushMesh, fernMesh, rockMesh, logMesh].forEach((mesh) => {
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      scene.add(mesh);
    });

    return { treeCount: pines.length + broadleaf.length };
  }
  scatterForest();

  function addLightShafts() {
    const shaftMaterial = new THREE.MeshBasicMaterial({ color: 0xe1f5fb, transparent: true, opacity: .045, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < 16; i++) {
      const sample = routeSample(rand(0, 1));
      const side = Math.random() < .5 ? -1 : 1;
      const base = sample.p.clone().addScaledVector(sample.right, side * rand(10, 30));
      const top = base.clone().add(new THREE.Vector3(rand(-16, 16), rand(22, 34), rand(-18, 18)));
      const width = rand(1.7, 4.5);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute([
        base.x - width, base.y, base.z,
        base.x + width, base.y, base.z,
        top.x + width * .22, top.y, top.z,
        base.x - width, base.y, base.z,
        top.x + width * .22, top.y, top.z,
        top.x - width * .22, top.y, top.z
      ], 3));
      geometry.computeVertexNormals();
      const shaft = new THREE.Mesh(geometry, shaftMaterial);
      shaft.material = shaftMaterial.clone();
      shaft.material.opacity = rand(.025, .065);
      scene.add(shaft);
    }
  }
  addLightShafts();

  function makeParticleTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
    gradient.addColorStop(0, "rgba(255,255,255,.78)");
    gradient.addColorStop(.24, "rgba(255,255,255,.48)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(canvas);
  }
  const particleTexture = makeParticleTexture();
  const snowGeometry = new THREE.BufferGeometry();
  const SNOW_COUNT = 480;
  const snowPositions = new Float32Array(SNOW_COUNT * 3);
  for (let i = 0; i < SNOW_COUNT; i++) {
    snowPositions[i * 3] = rand(-36, 36);
    snowPositions[i * 3 + 1] = rand(1, 23);
    snowPositions[i * 3 + 2] = rand(-40, 40);
  }
  snowGeometry.setAttribute("position", new THREE.BufferAttribute(snowPositions, 3));
  const snowfall = new THREE.Points(snowGeometry, new THREE.PointsMaterial({
    color: 0xf3f8fa, map: particleTexture, size: .28, transparent: true, opacity: .62, depthWrite: false
  }));
  scene.add(snowfall);

  function createRallyCar() {
    const root = new THREE.Group();
    root.name = "RallyCar";
    const chassis = new THREE.Group();
    chassis.name = "Chassis";
    root.add(chassis);
    const wheels = {};
    const mudflaps = [];
    const brakeLights = [];
    let modelLoaded = false;

    new GLTFLoader().load("carglb/source/car_glb.glb", (gltf) => {
      const model = gltf.scene;
      model.name = "Datsun240K";
      model.updateMatrixWorld(true);

      const originalBox = new THREE.Box3().setFromObject(model);
      const originalSize = originalBox.getSize(new THREE.Vector3());
      const scale = 4.15 / Math.max(originalSize.z, .001);
      model.scale.setScalar(scale);
      model.updateMatrixWorld(true);

      const scaledBox = new THREE.Box3().setFromObject(model);
      const center = scaledBox.getCenter(new THREE.Vector3());
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y -= scaledBox.min.y;
      model.updateMatrixWorld(true);

      model.traverse((object) => {
        if (!object.isMesh) return;
        object.castShadow = true;
        object.receiveShadow = true;
        if (object.material) {
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((material) => {
            material.side = THREE.DoubleSide;
            if (material.name && /red|glass|light/i.test(material.name)) {
              if (/red/i.test(material.name)) {
                material.emissive = material.emissive || new THREE.Color(0x000000);
                material.emissive.set(0xff1111);
                material.emissiveIntensity = .35;
                brakeLights.push(object);
              }
            }
          });
        }
      });
      chassis.add(model);

      const wheelNames = ["Cylinder.013", "Cylinder.012", "Cylinder.011", "Cylinder.007"];
      const wheelNodes = [];
      model.traverse((object) => {
        if (wheelNames.includes(object.name)) wheelNodes.push(object);
      });

      wheelNodes.forEach((assembly, index) => {
        assembly.updateWorldMatrix(true, true);
        const worldPosition = new THREE.Vector3();
        assembly.getWorldPosition(worldPosition);
        const localPosition = chassis.worldToLocal(worldPosition.clone());
        const wheelBounds = new THREE.Box3().setFromObject(assembly);
        const wheelSize = wheelBounds.getSize(new THREE.Vector3()).toArray().sort((a, b) => b - a);
        const detectedRadius = wheelSize[1] * .5;
        const radius = Number.isFinite(detectedRadius) && detectedRadius > .1 && detectedRadius < .8
          ? detectedRadius
          : .37;
        const pivot = new THREE.Group();
        pivot.name = `WheelPivot-${index}`;
        pivot.position.copy(localPosition);
        chassis.add(pivot);
        chassis.updateMatrixWorld(true);
        pivot.attach(assembly);

        const spin = new THREE.Group();
        spin.name = `WheelSpin-${index}`;
        pivot.add(spin);
        spin.attach(assembly);
        const restQuaternion = assembly.quaternion.clone();

        const front = localPosition.z > 0;
        const side = localPosition.x > 0 ? 1 : -1;
        const name = `${front ? "F" : "R"}${side > 0 ? "R" : "L"}`;
        wheels[name] = {
          steerPivot: pivot, spinGroup: spin, assembly, restQuaternion, front, side,
          radius, spinAxis: "x", spinAngle: 0, x: localPosition.x, z: localPosition.z
        };
      });

      modelLoaded = true;
    });

    return {
      root,
      chassis,
      wheels,
      mudflaps,
      brakeLights,
      isLoaded: () => modelLoaded,
      setBraking(isBraking) {
        brakeLights.forEach((light) => {
          if (!Array.isArray(light.material)) light.material = light.material;
          const materials = Array.isArray(light.material) ? light.material : [light.material];
          materials.forEach((material) => {
            if (material.emissive) material.emissiveIntensity = isBraking ? 2.5 : .35;
          });
        });
      }
    };
  }

  const rallyCar = createRallyCar();
  const car = rallyCar.root;
  const shell = rallyCar.chassis;
  const getWheels = () => Object.values(rallyCar.wheels);
  const mudflaps = rallyCar.mudflaps;
  scene.add(car);

  const state = {
    x: 0, z: 0, y: 0, heading: 0,
    vx: 0, vz: 0, speed: 0, steer: 0, slip: 0, gear: "N",
    steerInput: 0, steerAngle: 0, throttleInput: 0, handbrake: false, surfaceGrip: .84,
    active: false, elapsed: 0, completed: false, lastU: 0, checkpoint: 1,
    surface: "PACKED DIRT", grip: .84, wet: 0, mud: 0, snow: 0, drawAccumulator: 0,
    particles: [], splashParticles: [], lastSplash: 0, lastMessage: 0
  };
  const startSample = routeSample(.004);
  state.x = startSample.p.x;
  state.z = startSample.p.z;
  state.y = roadHeightAt(startSample.p.x, startSample.p.z, 0, .004);
  state.heading = Math.atan2(startSample.t.x, startSample.t.z);
  car.position.set(state.x, state.y, state.z);
  car.rotation.y = state.heading;

  const keys = new Set();
  window.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(key)) event.preventDefault();
    keys.add(key);
    if (key === "c") toggleCamera();
    if (key === "r") resetCar();
  });
  window.addEventListener("keyup", (event) => keys.delete(event.key.toLowerCase()));
  window.addEventListener("blur", () => keys.clear());
  const cameraModes = ["DRIFT CAM", "HOOD CAM"];
  let cameraMode = 0;
  function toggleCamera() {
    cameraMode = (cameraMode + 1) % cameraModes.length;
    orbitYaw = 0;
    orbitPitch = .12;
    orbitDistance = 6.2;
    cameraFollowHeading = state.heading;
    cameraRoll = 0;
    cameraShakeImpulse = 0;
    $("view-label").textContent = cameraModes[cameraMode];
  }

  let audioContext = null;
  let engineOsc = null;
  let engineGain = null;
  let skidGain = null;
  let ambientGain = null;
  let waterGain = null;
  let soundEnabled = true;
  function createAudio() {
    if (audioContext) {
      audioContext.resume();
      return;
    }
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioContext = new AudioContextClass();
    engineOsc = audioContext.createOscillator();
    engineOsc.type = "sawtooth";
    const engineFilter = audioContext.createBiquadFilter();
    engineFilter.type = "lowpass";
    engineFilter.frequency.value = 420;
    engineGain = audioContext.createGain();
    engineGain.gain.value = 0;
    engineOsc.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(audioContext.destination);
    engineOsc.start();

    const buffer = audioContext.createBuffer(1, audioContext.sampleRate * 2, audioContext.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = (Math.random() * 2 - 1) * .3;
    const noise = audioContext.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const skidFilter = audioContext.createBiquadFilter();
    skidFilter.type = "bandpass";
    skidFilter.frequency.value = 1250;
    skidGain = audioContext.createGain();
    skidGain.gain.value = 0;
    noise.connect(skidFilter);
    skidFilter.connect(skidGain);
    skidGain.connect(audioContext.destination);
    noise.start();

    const wind = audioContext.createBufferSource();
    wind.buffer = buffer;
    wind.loop = true;
    const windFilter = audioContext.createBiquadFilter();
    windFilter.type = "lowpass";
    windFilter.frequency.value = 290;
    ambientGain = audioContext.createGain();
    ambientGain.gain.value = .045;
    wind.connect(windFilter);
    windFilter.connect(ambientGain);
    ambientGain.connect(audioContext.destination);
    wind.start();
    waterGain = audioContext.createGain();
    waterGain.gain.value = 0;
    const splashNoise = audioContext.createBufferSource();
    splashNoise.buffer = buffer;
    splashNoise.loop = true;
    const splashFilter = audioContext.createBiquadFilter();
    splashFilter.type = "lowpass";
    splashFilter.frequency.value = 1900;
    splashNoise.connect(splashFilter);
    splashFilter.connect(waterGain);
    waterGain.connect(audioContext.destination);
    splashNoise.start();
  }
  $("sound-button").addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    $("sound-label").textContent = soundEnabled ? "SOUND ON" : "SOUND OFF";
    $("sound-button").setAttribute("aria-label", soundEnabled ? "Mute sound" : "Enable sound");
    if (audioContext && ambientGain) ambientGain.gain.setTargetAtTime(soundEnabled ? .045 : 0, audioContext.currentTime, .08);
  });

  const dustGeometry = new THREE.BufferGeometry();
  const DUST_COUNT = 380;
  const dustPositions = new Float32Array(DUST_COUNT * 3);
  const dustColors = new Float32Array(DUST_COUNT * 3);
  dustGeometry.setAttribute("position", new THREE.BufferAttribute(dustPositions, 3));
  dustGeometry.setAttribute("color", new THREE.BufferAttribute(dustColors, 3));
  const dustCloud = new THREE.Points(dustGeometry, new THREE.PointsMaterial({
    color: 0xffffff, vertexColors: true, map: particleTexture, size: .8,
    transparent: true, opacity: .78, depthWrite: false, sizeAttenuation: true
  }));
  scene.add(dustCloud);
  const splashGeometry = new THREE.BufferGeometry();
  const SPLASH_COUNT = 180;
  const splashPositions = new Float32Array(SPLASH_COUNT * 3);
  splashGeometry.setAttribute("position", new THREE.BufferAttribute(splashPositions, 3));
  const splashCloud = new THREE.Points(splashGeometry, new THREE.PointsMaterial({ color: 0xc7e3eb, map: particleTexture, size: .4, transparent: true, opacity: .82, depthWrite: false, sizeAttenuation: true }));
  scene.add(splashCloud);
  const particlePool = Array.from({ length: DUST_COUNT }, () => ({
    life: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, color: new THREE.Color()
  }));
  const splashPool = Array.from({ length: SPLASH_COUNT }, () => ({ life: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }));
  let particleCursor = 0, splashCursor = 0;
  const previousRuts = Array.from({ length: 4 }, () => [null]);

  function emitParticle(water, intensity) {
    const pool = water ? splashPool : particlePool;
    const cursor = water ? splashCursor++ : particleCursor++;
    const particle = pool[cursor % pool.length];
    const wheel = cursor % 4;
    const side = wheel % 2 ? 1 : -1;
    const axle = wheel < 2 ? 1.28 : -1.25;
    const forwardX = Math.sin(state.heading), forwardZ = Math.cos(state.heading);
    const lateralX = Math.cos(state.heading), lateralZ = -Math.sin(state.heading);
    particle.x = state.x + forwardX * axle + lateralX * side * .94;
    particle.y = state.y + .16;
    particle.z = state.z + forwardZ * axle + lateralZ * side * .94;
    particle.vx = -state.vx * .08 + rand(-1.3, 1.3);
    particle.vz = -state.vz * .08 + rand(-1.3, 1.3);
    particle.vy = rand(water ? 1.3 : state.mud > .38 ? .6 : .35, water ? 4.5 : state.mud > .38 ? 3.2 : 2.5)
      * (water ? 1 : Math.max(.45, intensity));
    particle.life = rand(water ? .32 : .45, water ? .9 : 1.5) * Math.min(1.4, intensity);
    if (!water) {
      particle.color.setHex(state.mud > .38 ? 0x79523a : state.snow > .32 ? 0xe4f3f8 : 0x91816d);
    }
  }

  function drawTireMarks(dt, sample, intensity) {
    const { ctx, canvas, texture, bumpCtx, bumpCanvas, bumpMap, roughnessCtx, roughnessCanvas, roughnessMap } = roadTextureData;
    if (intensity < .12 || Math.abs(state.speed) < 2.2 || state.wet > .65) {
      for (let w = 0; w < 4; w++) previousRuts[w][0] = null;
      return;
    }
    state.drawAccumulator += dt;
    if (state.drawAccumulator < .045) return;
    state.drawAccumulator = 0;
    const forwardX = Math.sin(state.heading), forwardZ = Math.cos(state.heading);
    const rightX = Math.cos(state.heading), rightZ = -Math.sin(state.heading);
    for (let w = 0; w < 4; w++) {
      const side = w % 2 ? 1 : -1;
      const axle = w < 2 ? 1.28 : -1.25;
      const wx = state.x + forwardX * axle + rightX * side * .94;
      const wz = state.z + forwardZ * axle + rightZ * side * .94;
      const track = closestTrack(new THREE.Vector3(wx, 0, wz));
      const lateral = (wx - track.point.x) * track.right.x + (wz - track.point.z) * track.right.z;
      if (Math.abs(lateral) > ROAD_WIDTH * .5 + .7) {
        previousRuts[w][0] = null;
        continue;
      }
      const px = clamp((lateral / ROAD_WIDTH + .5) * canvas.width, 2, canvas.width - 2);
      const py = track.progress * canvas.height;
      const previous = previousRuts[w][0];
      const mudMark = state.wet <= .35 && state.mud > .38;
      const snowMark = !mudMark && state.wet <= .35 && state.snow > .32;
      const markColor = mudMark ? "rgba(35,24,18,.82)" : snowMark ? "rgba(48,67,82,.72)" : "rgba(54,43,33,.62)";
      const markRoughness = mudMark ? 48 : snowMark ? 76 : 164;
      ctx.strokeStyle = markColor;
      ctx.fillStyle = markColor;
      ctx.lineWidth = clamp(11 + intensity * 8, 11, 23);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (previous && Math.abs(py - previous.y) < canvas.height * .15) {
        ctx.beginPath();
        ctx.moveTo(previous.x, previous.y);
        ctx.lineTo(px, py);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(px, py, ctx.lineWidth * .35, 0, TAU);
        ctx.fillStyle = `rgba(42,54,61,${clamp(.12 + intensity * .15, .12, .38)})`;
        ctx.fill();
      }
      previousRuts[w][0] = { x: px, y: py };

      roughnessCtx.strokeStyle = `rgb(${markRoughness},${markRoughness},${markRoughness})`;
      roughnessCtx.fillStyle = `rgb(${markRoughness},${markRoughness},${markRoughness})`;
      roughnessCtx.lineWidth = ctx.lineWidth;
      roughnessCtx.lineCap = "round";
      bumpCtx.lineCap = "round";
      bumpCtx.lineWidth = ctx.lineWidth + 7;
      bumpCtx.strokeStyle = "rgb(204,204,204)";
      if (previous && Math.abs(py - previous.y) < canvas.height * .15) {
        roughnessCtx.beginPath();
        roughnessCtx.moveTo(previous.x, previous.y);
        roughnessCtx.lineTo(px, py);
        roughnessCtx.stroke();
        bumpCtx.beginPath();
        bumpCtx.moveTo(previous.x, previous.y);
        bumpCtx.lineTo(px, py);
        bumpCtx.stroke();
      } else {
        roughnessCtx.beginPath();
        roughnessCtx.arc(px, py, ctx.lineWidth * .35, 0, TAU);
        roughnessCtx.fill();
        bumpCtx.fillStyle = "rgb(204,204,204)";
        bumpCtx.beginPath();
        bumpCtx.arc(px, py, ctx.lineWidth * .55, 0, TAU);
        bumpCtx.fill();
      }
      bumpCtx.lineWidth = Math.max(5, ctx.lineWidth - 5);
      bumpCtx.strokeStyle = mudMark ? "rgb(72,72,72)" : "rgb(98,98,98)";
      if (previous && Math.abs(py - previous.y) < canvas.height * .15) {
        bumpCtx.beginPath();
        bumpCtx.moveTo(previous.x, previous.y);
        bumpCtx.lineTo(px, py);
        bumpCtx.stroke();
      }
    }
    texture.needsUpdate = true;
    roughnessMap.needsUpdate = true;
    bumpMap.needsUpdate = true;
  }

  let cameraPosition = new THREE.Vector3();
  let cameraLook = new THREE.Vector3();
  let orbitYaw = 0;
  let orbitPitch = .12;
  let orbitDistance = 6.2;
  let cameraFollowHeading = state.heading;
  let cameraRoll = 0;
  let cameraFov = camera.fov;
  let cameraShakeImpulse = 0;
  let cameraPreviousHeading = state.heading;
  let cameraPreviousVx = state.vx;
  let cameraPreviousVz = state.vz;
  let cameraPreviousWet = state.wet;
  let orbitDragging = false;
  let orbitLastX = 0;
  let orbitLastY = 0;
  renderer.domElement.addEventListener("pointerdown", (event) => {
    if (cameraMode === 1) return;
    orbitDragging = true;
    orbitLastX = event.clientX;
    orbitLastY = event.clientY;
    renderer.domElement.setPointerCapture(event.pointerId);
  });
  renderer.domElement.addEventListener("pointermove", (event) => {
    if (!orbitDragging) return;
    const dx = event.clientX - orbitLastX;
    const dy = event.clientY - orbitLastY;
    orbitLastX = event.clientX;
    orbitLastY = event.clientY;
    orbitYaw -= dx * .004;
    orbitPitch = clamp(orbitPitch + dy * .0025, -.18, .65);
  });
  renderer.domElement.addEventListener("pointerup", (event) => {
    orbitDragging = false;
    if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
  });
  renderer.domElement.addEventListener("pointercancel", () => { orbitDragging = false; });
  renderer.domElement.addEventListener("wheel", (event) => {
    if (cameraMode === 1) return;
    event.preventDefault();
    orbitDistance = clamp(orbitDistance + event.deltaY * .008, 4.1, 9);
  }, { passive: false });
  const clock = new THREE.Clock();
  let hudTimer = 0;
  let lastFrame = performance.now();
  let fpsSmooth = 60;
  let shadowFrame = 0;

  function resetCar() {
    const sample = routeSample(.004);
    state.x = sample.p.x;
    state.z = sample.p.z;
    state.y = roadHeightAt(sample.p.x, sample.p.z, 0, .004);
    state.heading = Math.atan2(sample.t.x, sample.t.z);
    state.vx = 0;
    state.vz = 0;
    state.speed = 0;
    state.steer = 0;
    state.slip = 0;
    state.gear = "N";
    rallyCar.setBraking(false);
    car.position.set(state.x, state.y, state.z);
    car.rotation.y = state.heading;
    if (state.active) showMessage("CAR RESET");
  }

  function showMessage(text) {
    const message = $("message");
    message.textContent = text;
    message.classList.add("show");
    state.lastMessage = performance.now() + 1500;
  }

  function updateSurface(sample) {
    let nearestWater = Infinity;
    for (const puddle of puddles) {
      const dx = (state.x - puddle.position.x) / puddle.radiusX;
      const dz = (state.z - puddle.position.z) / puddle.radiusZ;
      nearestWater = Math.min(nearestWater, Math.sqrt(dx * dx + dz * dz));
    }
    state.wet = 1 - smoothstep(.72, 1.42, nearestWater);
    const progressMud = Math.max(
      progressPatch(sample.progress, .17, .136),
      progressPatch(sample.progress, .48, .148),
      progressPatch(sample.progress, .75, .14)
    ) * .9;
    const edgeSnow = smoothstep(3.25, 5.15, Math.abs(sample.lateral)) * .94;
    const shadedSnow = Math.max(
      progressPatch(sample.progress, .37, .09),
      progressPatch(sample.progress, .64, .095)
    ) * .78;
    state.snow = clamp(Math.max(edgeSnow, shadedSnow), 0, 1);
    state.mud = clamp(Math.max(progressMud, smoothstep(4.7, 7.4, Math.abs(sample.lateral)) * .5)
      * (1 - state.wet) * (1 - state.snow * .72), 0, 1);
    if (state.wet > .22) {
      state.surface = "WET / HYDROPLANING";
      state.grip = lerp(.48, .12, smoothstep(.22, .9, state.wet));
    } else if (state.mud > .38) {
      state.surface = "DEEP MUD";
      state.grip = lerp(.84, .38, state.mud);
    } else if (state.snow > .32) {
      state.surface = "SNOW / SLUSH";
      state.grip = lerp(.84, .43, state.snow);
    } else {
      state.surface = "PACKED DIRT";
      state.grip = .84;
    }
  }

  function updatePhysics(dt) {
    const forward = Math.sin(state.heading);
    const forwardZ = Math.cos(state.heading);
    const right = Math.cos(state.heading);
    const rightZ = -Math.sin(state.heading);
    const throttle = keys.has("w") || keys.has("arrowup");
    const reverseInput = keys.has("s") || keys.has("arrowdown");
    const left = keys.has("a") || keys.has("arrowleft") ? 1 : 0;
    const rightInput = keys.has("d") || keys.has("arrowright") ? 1 : 0;
    const steerInput = left - rightInput;
    const handbrake = keys.has(" ");
    state.steerInput = steerInput;
    state.throttleInput = throttle ? 1 : 0;
    state.handbrake = handbrake;
    const sample = closestTrack(new THREE.Vector3(state.x, 0, state.z));
    updateSurface(sample);
    state.surfaceGrip = state.grip;
    ssrPass.enabled = state.wet > .3;

    let longitudinal = state.vx * forward + state.vz * forwardZ;
    let lateral = state.vx * right + state.vz * rightZ;
    const grip = state.grip;
    const forwardAcceleration = state.mud > .38 ? 5.2 : state.snow > .32 ? 8.2 : state.wet > .22 ? 6.4 : 12;
    const reverseAcceleration = state.mud > .38 ? 3.8 : state.snow > .32 ? 5.5 : state.wet > .22 ? 4.2 : 7.2;
    const brakeDeceleration = state.mud > .38 ? 9 : state.snow > .32 ? 8 : state.wet > .22 ? 4.5 : 24;
    let braking = false;
    if (throttle) {
      if (longitudinal < -.5) {
        longitudinal = Math.min(-.5, longitudinal + brakeDeceleration * dt);
        braking = true;
      } else {
        longitudinal = Math.min(52, longitudinal + forwardAcceleration * dt);
      }
    } else if (reverseInput) {
      if (longitudinal > .5) {
        longitudinal = Math.max(.5, longitudinal - brakeDeceleration * dt);
        braking = true;
      } else {
        longitudinal = Math.max(-11.8, longitudinal - reverseAcceleration * dt);
      }
    } else {
      const rollingResistance = .12 + state.mud * 1.45 + state.snow * .42 + state.wet * .34;
      longitudinal *= Math.max(0, 1 - rollingResistance * dt);
    }
    const lateralGrip = handbrake ? .42 : grip * (1 - state.wet * .74);
    lateral *= Math.max(0, 1 - (3.4 + lateralGrip * 11.8) * dt);
    const steeringResponse = clamp(Math.abs(longitudinal) / 4, .14, 1);
    state.steer = lerp(state.steer, steerInput * .52, 1 - Math.exp(-dt * 8));
    const yawRate = state.steer * steeringResponse * (1.28 + Math.min(Math.abs(longitudinal), 23) * .035)
      * (handbrake ? 1.62 : 1) * (1 - state.wet * .25);
    state.heading += yawRate * dt;
    if (Math.abs(longitudinal) < .08 && !throttle && !reverseInput) longitudinal = 0;

    const newForwardX = Math.sin(state.heading), newForwardZ = Math.cos(state.heading);
    const newRightX = Math.cos(state.heading), newRightZ = -Math.sin(state.heading);
    state.vx = newForwardX * longitudinal + newRightX * lateral;
    state.vz = newForwardZ * longitudinal + newRightZ * lateral;
    const offTrack = Math.abs(sample.lateral);
    if (offTrack > 6.8) {
      const correction = Math.min(1, (offTrack - 6.8) * .065);
      state.vx += (sample.point.x - state.x) * correction * dt;
      state.vz += (sample.point.z - state.z) * correction * dt;
      state.vx *= 1 - correction * dt * .35;
      state.vz *= 1 - correction * dt * .35;
    }
    if (offTrack > 10) {
      const outside = sample.lateral > 0 ? 1 : -1;
      state.vx -= sample.right.x * outside * (offTrack - 9) * 1.3 * dt;
      state.vz -= sample.right.z * outside * (offTrack - 9) * 1.3 * dt;
    }
    state.x += state.vx * dt;
    state.z += state.vz * dt;
    state.speed = Math.sqrt(state.vx * state.vx + state.vz * state.vz);
    state.slip = Math.abs(Math.atan2(lateral, Math.max(1, Math.abs(longitudinal))));

    const roadSample = closestTrack(new THREE.Vector3(state.x, 0, state.z));
    const contacts = [];
    let activeWheels = getWheels();
    if (activeWheels.length === 0) {
      activeWheels = [
        { front: true, x: -.94, z: 1.28 },
        { front: true, x: .94, z: 1.28 },
        { front: false, x: -.94, z: -1.25 },
        { front: false, x: .94, z: -1.25 }
      ];
    }
    for (const wheel of activeWheels) {
      const wheelX = state.x + newForwardX * wheel.z + newRightX * wheel.x;
      const wheelZ = state.z + newForwardZ * wheel.z + newRightZ * wheel.x;
      const wheelLateral = (wheelX - roadSample.point.x) * roadSample.right.x
        + (wheelZ - roadSample.point.z) * roadSample.right.z;
      const onRoad = Math.abs(wheelLateral) <= ROAD_WIDTH * .5;
      const height = terrainHeight(wheelX, wheelZ)
        + (onRoad ? .065 + roadRelief(wheelLateral, roadSample.progress, wheelX, wheelZ) : 0);
      contacts.push({ wheel, height });
    }
    const averageHeight = contacts.reduce((sum, contact) => sum + contact.height, 0) / contacts.length;
    state.y = lerp(state.y, averageHeight, 1 - Math.exp(-dt * 16));
    car.position.set(state.x, state.y + Math.sin(performance.now() * .018) * Math.min(.035, state.speed * .001), state.z);
    const yawDiff = Math.atan2(Math.sin(state.heading - Math.atan2(roadSample.tangent.x, roadSample.tangent.z)), Math.cos(state.heading - Math.atan2(roadSample.tangent.x, roadSample.tangent.z)));
    const frontHeight = contacts.filter((contact) => contact.wheel.front).reduce((sum, contact) => sum + contact.height, 0) / 2;
    const rearHeight = contacts.filter((contact) => !contact.wheel.front).reduce((sum, contact) => sum + contact.height, 0) / 2;
    const leftHeight = contacts.filter((contact) => contact.wheel.x < 0).reduce((sum, contact) => sum + contact.height, 0) / 2;
    const rightHeight = contacts.filter((contact) => contact.wheel.x > 0).reduce((sum, contact) => sum + contact.height, 0) / 2;
    const surfacePitch = Math.atan2(rearHeight - frontHeight, 2.53) * .55;
    const surfaceRoll = Math.atan2(rightHeight - leftHeight, 1.88) * .55;
    const roll = clamp(surfaceRoll - yawDiff * .12 - state.steer * Math.min(state.speed / 30, 1) * .08, -.16, .16);
    const pitch = clamp(surfacePitch + (braking ? .085 : 0)
      - (throttle || (reverseInput && longitudinal < -.5)) * Math.min(state.speed / 50, .04), -.1, .14);
    shell.rotation.set(pitch, 0, roll);
    car.rotation.y = state.heading;
    rallyCar.setBraking(braking);
    for (const { wheel, height } of contacts) {
      if (!wheel.steerPivot || !wheel.spinGroup) continue;
      wheel.steerPivot.position.y = .37 + clamp(height - state.y, -.13, .13);
    }
    mudflaps.forEach((flap, i) => { flap.rotation.x = Math.sin(performance.now() * .014 + i) * Math.min(.16, state.speed * .004); });

    state.gear = longitudinal < -.45 || (reverseInput && longitudinal <= .5)
      ? "R"
      : longitudinal > .45
        ? String(clamp(Math.floor(longitudinal * 3.6 / 42) + 1, 1, 6))
        : "N";
    const drift = state.slip * Math.min(state.speed / 15, 1.25);
    const particleIntensity = clamp(drift * 1.35 + state.mud * .5 + state.snow * .25 + state.wet * .35, 0, 1.6);
    if (state.active && state.speed > 4 && particleIntensity > .1) {
      const count = Math.ceil(particleIntensity * (state.wet > .3 ? 14 : state.mud > .38 ? 10 : state.snow > .32 ? 9 : 6) * dt * 60);
      for (let i = 0; i < count; i++) emitParticle(state.wet > .34, particleIntensity);
    }
    updateParticles(dt, state.wet > .34 && particleIntensity > .15);
    drawTireMarks(dt, roadSample, particleIntensity);

    if (state.active) {
      state.elapsed += dt;
      updateProgress(roadSample.progress);
    }
    return { sample: roadSample, throttle: throttle ? 1 : 0, brake: braking ? 1 : 0, handbrake, drift };
  }

  function updateRallyWheels(wheels, state, dt) {
    const maxSteer = .52;
    const wheelbase = 2.53;
    const trackWidth = 1.88;
    const targetSteer = clamp(state.steerInput, -1, 1) * maxSteer;
    const steerRate = Math.abs(targetSteer) > .001 ? 14 : 20;
    state.steerAngle += (targetSteer - state.steerAngle) * (1 - Math.exp(-steerRate * dt));

    const forwardSpeed = state.vx * Math.sin(state.heading) + state.vz * Math.cos(state.heading);
    const grip = Number.isFinite(state.surfaceGrip) ? state.surfaceGrip : .84;
    const throttle = clamp(state.throttleInput || 0, 0, 1);
    const slipperySurface = state.mud > .08 || state.snow > .08 || state.wet > .08;
    const slipAmount = slipperySurface && grip < .75
      ? clamp((.75 - grip) / .75, 0, 1) * throttle
      : 0;

    for (const wheel of wheels) {
      if (!wheel.steerPivot || !wheel.spinGroup) continue;
      const side = wheel.side || (wheel.x > 0 ? 1 : -1);

      if (wheel.front) {
        let steerAngle = state.steerAngle;
        if (Math.abs(steerAngle) > .01) {
          const turningLeft = steerAngle > 0;
          const isInner = (turningLeft && side < 0) || (!turningLeft && side > 0);
          const turnRadius = wheelbase / Math.tan(Math.abs(steerAngle));
          const wheelRadius = Math.max(.1, turnRadius + (isInner ? -1 : 1) * trackWidth * .5);
          steerAngle = Math.sign(steerAngle) * Math.atan(wheelbase / wheelRadius);
        }
        wheel.steerPivot.rotation.y = steerAngle;
      } else {
        wheel.steerPivot.rotation.y = 0;
      }

      const radius = Number.isFinite(wheel.radius) && wheel.radius > .1 ? wheel.radius : .37;
      let omega = forwardSpeed / radius;
      if (wheel.front || !state.handbrake) {
        if (slipAmount > 0 && forwardSpeed >= -.5) {
          const spinBoost = wheel.front ? .12 : .22;
          const scrubRate = wheel.front ? 3 : 5;
          omega = omega * (1 + slipAmount * spinBoost) + throttle * slipAmount * scrubRate;
        }
      } else {
        omega *= .08;
      }

      wheel.spinAngle = (wheel.spinAngle || 0) + omega * dt;
      wheel.spinGroup.rotation[wheel.spinAxis || "x"] = wheel.spinAngle;
    }
  }

  function updateParticles(dt, splash) {
    for (let i = 0; i < DUST_COUNT; i++) {
      const p = particlePool[i];
      if (p.life > 0) {
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vy -= 2.8 * dt;
        p.vx *= .985;
        p.vz *= .985;
      }
      const k = i * 3;
      dustPositions[k] = p.life > 0 ? p.x : 0;
      dustPositions[k + 1] = p.life > 0 ? p.y : -1000;
      dustPositions[k + 2] = p.life > 0 ? p.z : 0;
      dustColors[k] = p.color.r;
      dustColors[k + 1] = p.color.g;
      dustColors[k + 2] = p.color.b;
    }
    dustGeometry.attributes.position.needsUpdate = true;
    dustGeometry.attributes.color.needsUpdate = true;
    dustGeometry.computeBoundingSphere();
    let aliveSplash = 0;
    for (let i = 0; i < SPLASH_COUNT; i++) {
      const p = splashPool[i];
      if (p.life > 0) {
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vy -= 4.8 * dt;
        p.vx *= .97;
        p.vz *= .97;
        aliveSplash++;
      }
      const k = i * 3;
      splashPositions[k] = p.life > 0 ? p.x : 0;
      splashPositions[k + 1] = p.life > 0 ? p.y : -1000;
      splashPositions[k + 2] = p.life > 0 ? p.z : 0;
    }
    splashGeometry.attributes.position.needsUpdate = true;
    splashGeometry.computeBoundingSphere();
    splashCloud.material.opacity = splash ? .88 : aliveSplash ? .7 : .3;
    if (splash && audioContext && soundEnabled && waterGain && performance.now() - state.lastSplash > 550) {
      state.lastSplash = performance.now();
      waterGain.gain.cancelScheduledValues(audioContext.currentTime);
      waterGain.gain.setValueAtTime(.0001, audioContext.currentTime);
      waterGain.gain.exponentialRampToValueAtTime(.11, audioContext.currentTime + .055);
      waterGain.gain.exponentialRampToValueAtTime(.0001, audioContext.currentTime + .45);
    }
  }

  function updateProgress(progress) {
    if (state.lastU > .82 && progress < .18 && state.speed > 7) {
      state.completed = true;
      state.active = false;
      showMessage("STAGE COMPLETE · " + formatTime(state.elapsed));
    }
    state.lastU = progress;
    const newCheckpoint = Math.floor(progress * 4) + 1;
    if (newCheckpoint > state.checkpoint && newCheckpoint <= 4) {
      state.checkpoint = newCheckpoint;
      $("split").innerHTML = String(newCheckpoint).padStart(2, "0") + " <small>/ 04</small>";
      const label = ["START LINE", "SPLIT 01 · THE NORTH BEND", "SPLIT 02 · CREEK CROSSING", "SPLIT 03 · OLD GROWTH"][newCheckpoint - 1];
      $("checkpoint-label").textContent = label;
      $("checkpoint").style.opacity = 1;
      setTimeout(() => { $("checkpoint").style.opacity = .32; }, 2000);
    }
  }

  function formatTime(time) {
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    const milliseconds = Math.floor((time % 1) * 1000);
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(milliseconds).padStart(3, "0")}`;
  }

  function updateCamera(dt, telemetry) {
    const safeDt = Math.max(dt, .001);
    const forwardX = Math.sin(state.heading), forwardZ = Math.cos(state.heading);
    const rightX = Math.cos(state.heading), rightZ = -Math.sin(state.heading);
    const signedSpeed = state.vx * forwardX + state.vz * forwardZ;
    const velocityHeading = state.speed > .15 ? Math.atan2(state.vx, state.vz) : state.heading;
    const angleDelta = (target, current) => Math.atan2(Math.sin(target - current), Math.cos(target - current));
    const yawRate = angleDelta(state.heading, cameraPreviousHeading) / safeDt;
    const worldAccelerationX = (state.vx - cameraPreviousVx) / safeDt;
    const worldAccelerationZ = (state.vz - cameraPreviousVz) / safeDt;
    const lateralG = clamp((worldAccelerationX * rightX + worldAccelerationZ * rightZ) / 9.81, -8, 8);

    let followHeading = state.heading;
    if (signedSpeed < -1) {
      followHeading = velocityHeading;
    } else if (state.speed > 5 && signedSpeed > 0) {
      const slipAngle = angleDelta(velocityHeading, state.heading);
      const velocityBlend = clamp((state.speed - 5) / 18, 0, .62);
      followHeading += slipAngle * velocityBlend;
    }
    const followRate = signedSpeed < -1 ? 2.8 : 5.2;
    cameraFollowHeading += angleDelta(followHeading, cameraFollowHeading)
      * (1 - Math.exp(-followRate * safeDt));

    const terrainRoughness = clamp(
      (1 - state.grip) * .62 + state.mud * .22 + state.snow * .12 + state.wet * .08,
      0,
      1
    );
    const waterImpact = state.wet > .45 && cameraPreviousWet <= .45;
    const hardBrake = Boolean(telemetry.brake) && state.speed > 12;
    const impact = waterImpact ? .12 : hardBrake ? .045 : 0;
    cameraShakeImpulse = Math.max(cameraShakeImpulse * Math.exp(-5.5 * safeDt), impact);
    cameraRoll += (clamp(-lateralG * .0052, -.045, .045) - cameraRoll)
      * (1 - Math.exp(-4.8 * safeDt));

    const targetPosition = new THREE.Vector3();
    const lookAt = new THREE.Vector3();
    let targetFov;
    if (cameraMode === 1) {
      targetPosition.set(state.x + forwardX * .13, state.y + 1.57, state.z + forwardZ * .13);
      lookAt.set(state.x + forwardX * 20, state.y + .8, state.z + forwardZ * 20);
      targetFov = 76 + clamp((state.speed - 12) / 35, 0, 1) * 7;
    } else {
      const horizontalRadius = Math.cos(orbitPitch) * orbitDistance;
      const orbitAngle = cameraFollowHeading + orbitYaw;
      const phase = performance.now() * .001;
      const shakeAmplitude = .0015 + terrainRoughness * .016 + cameraShakeImpulse;
      const shakeX = (Math.sin(phase * 19) * .62 + Math.sin(phase * 31) * .38) * shakeAmplitude;
      const shakeZ = (Math.cos(phase * 23) * .62 + Math.sin(phase * 37) * .38) * shakeAmplitude;
      let offsetX = -Math.sin(orbitAngle) * horizontalRadius + shakeX;
      let offsetZ = -Math.cos(orbitAngle) * horizontalRadius + shakeZ;
      const shakenRadius = Math.hypot(offsetX, offsetZ) || horizontalRadius;
      offsetX *= horizontalRadius / shakenRadius;
      offsetZ *= horizontalRadius / shakenRadius;
      targetPosition.set(
        state.x + offsetX,
        state.y + 1.05 + Math.sin(orbitPitch) * orbitDistance,
        state.z + offsetZ
      );

      const lookHeading = cameraFollowHeading;
      const lookForwardX = Math.sin(lookHeading), lookForwardZ = Math.cos(lookHeading);
      const lookRightX = Math.cos(lookHeading), lookRightZ = -Math.sin(lookHeading);
      const lookAhead = 2.4 + clamp(state.speed * .12, 0, 4);
      const cornerLead = clamp(state.steer * .9 + yawRate * state.speed * .025, -1.3, 1.3);
      lookAt.set(
        state.x + lookForwardX * lookAhead + lookRightX * cornerLead,
        state.y + 1.05,
        state.z + lookForwardZ * lookAhead + lookRightZ * cornerLead
      );
      targetFov = 58 + clamp((state.speed - 12) / 35, 0, 1) * 7;
    }

    cameraFov += (targetFov - cameraFov) * (1 - Math.exp(-3.5 * safeDt));
    cameraPosition.copy(targetPosition);
    cameraLook.copy(lookAt);
    camera.position.copy(cameraPosition);
    camera.lookAt(cameraLook);
    camera.rotateZ(cameraRoll);
    camera.fov = cameraFov;
    camera.updateProjectionMatrix();
    bokehPass.uniforms.focus.value = cameraMode === 1 ? 4.5 : orbitDistance;
    bokehPass.enabled = cameraMode === 1 && state.speed > 14;
    motionBlurPass.enabled = state.speed > 25;
    motionBlurPass.uniforms.damp.value = state.speed > 35 ? .09 : state.speed > 25 ? .04 : 0;

    cameraPreviousHeading = state.heading;
    cameraPreviousVx = state.vx;
    cameraPreviousVz = state.vz;
    cameraPreviousWet = state.wet;
  }

  function updateHud(dt, telemetry) {
    hudTimer += dt;
    if (hudTimer < .08) return;
    hudTimer = 0;
    const speed = Math.round(state.speed * 3.6);
    $("speed").textContent = String(speed).padStart(3, "0");
    const rpm = Math.round(1200 + clamp(speed / 195, 0, 1) * 5900);
    $("rpm").textContent = rpm.toLocaleString("en-US");
    $("rpm-fill").style.width = `${clamp((rpm - 1000) / 6100, .05, 1) * 100}%`;
    $("gear").textContent = state.gear;
    $("timer").textContent = formatTime(state.elapsed);
    $("surface").textContent = state.surface;
    const surfaceDot = $("surface-dot");
    surfaceDot.classList.toggle("wet", state.wet > .18);
    surfaceDot.classList.toggle("mud", state.mud > .38 && state.wet <= .18);
    const message = $("message");
    if (performance.now() > state.lastMessage) message.classList.remove("show");
    if (audioContext && engineGain) {
      engineOsc.frequency.setTargetAtTime(48 + rpm * .035, audioContext.currentTime, .045);
      engineGain.gain.setTargetAtTime(soundEnabled ? (state.active ? .035 + clamp(state.speed / 38, 0, 1) * .065 : .018) : 0, audioContext.currentTime, .08);
      skidGain.gain.setTargetAtTime(soundEnabled && state.active ? clamp(telemetry.drift * .075 + (telemetry.handbrake ? .13 : 0), 0, .19) : 0, audioContext.currentTime, .12);
    }
  }

  function updateEnvironment(dt) {
    const pos = snowGeometry.attributes.position;
    for (let i = 0; i < SNOW_COUNT; i++) {
      const xIndex = i * 3;
      const yIndex = i * 3 + 1;
      pos.array[yIndex] -= dt * (1.2 + (i % 7) * .23);
      pos.array[xIndex] += Math.sin(performance.now() * .00025 + i) * dt * .34;
      const zIndex = xIndex + 2;
      if (pos.array[yIndex] < 0 || Math.hypot(pos.array[xIndex] - state.x, pos.array[zIndex] - state.z) > 48) {
        pos.array[yIndex] = rand(12, 24);
        pos.array[xIndex] = state.x + rand(-36, 36);
        pos.array[zIndex] = state.z + rand(-40, 40);
      }
    }
    pos.needsUpdate = true;
    causticTexture.offset.x = (causticTexture.offset.x + dt * .013) % 1;
    causticTexture.offset.y = (causticTexture.offset.y + dt * .009) % 1;
    for (const puddle of puddles) {
      puddle.rings.forEach((ring, i) => {
        const phase = (performance.now() * .00024 + i * .5) % 1;
        const scale = 1 + phase * .18;
        ring.scale.set(puddle.radiusX * scale, puddle.radiusZ * scale, 1);
        ring.material.opacity = .23 * (1 - phase);
      });
    }
  }

  $("start-button").addEventListener("click", () => {
    createAudio();
    if (audioContext && !soundEnabled) ambientGain.gain.setValueAtTime(0, audioContext.currentTime);
    state.active = true;
    state.completed = false;
    state.elapsed = 0;
    state.checkpoint = 1;
    state.lastU = 0;
    $("split").innerHTML = "01 <small>/ 04</small>";
    $("checkpoint-label").textContent = "START LINE";
    $("start-screen").classList.add("hidden");
    showMessage("STAGE START");
  });

  window.addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.7));
    resizePostProcessing();
  });

  function animate() {
    requestAnimationFrame(animate);
    if (++shadowFrame % 3 === 0) renderer.shadowMap.needsUpdate = true;
    const now = performance.now();
    const dt = Math.min(clock.getDelta(), .04);
    fpsSmooth = lerp(fpsSmooth, 1 / Math.max(.001, (now - lastFrame) / 1000), .08);
    lastFrame = now;
    const telemetry = updatePhysics(dt);
    updateRallyWheels(getWheels(), state, dt);
    updateCamera(dt, telemetry);
    updateEnvironment(dt);
    updateHud(dt, telemetry);
    composer.render(dt);
  }

  const initialOrbitRadius = Math.cos(orbitPitch) * orbitDistance;
  const initialOrbitAngle = cameraFollowHeading + orbitYaw;
  cameraPosition.set(
    state.x - Math.sin(initialOrbitAngle) * initialOrbitRadius,
    state.y + 1.05 + Math.sin(orbitPitch) * orbitDistance,
    state.z - Math.cos(initialOrbitAngle) * initialOrbitRadius
  );
  cameraLook.set(
    state.x + Math.sin(cameraFollowHeading) * 2.4,
    state.y + 1.05,
    state.z + Math.cos(cameraFollowHeading) * 2.4
  );
  camera.position.copy(cameraPosition);
  camera.lookAt(cameraLook);
  const composer = new EffectComposer(renderer);
  const composerPixelRatio = Math.min(renderer.getPixelRatio(), .9);
  composer.setPixelRatio(composerPixelRatio);
  composer.setSize(innerWidth, innerHeight);

  const renderPass = new RenderPass(scene, camera);
  const ssaoPass = new SSAOPass(scene, camera, innerWidth, innerHeight);
  ssaoPass.kernelSize = 16;
  ssaoPass.kernel.length = 0;
  ssaoPass.generateSampleKernel();
  ssaoPass.ssaoMaterial.defines.KERNEL_SIZE = 16;
  ssaoPass.ssaoMaterial.needsUpdate = true;
  ssaoPass.kernelRadius = 8;
  ssaoPass.minDistance = .002;
  ssaoPass.maxDistance = .12;
  const ssrPass = new SSRPass({
    renderer,
    scene,
    camera,
    width: Math.max(192, Math.round(innerWidth * composerPixelRatio * .38)),
    height: Math.max(192, Math.round(innerHeight * composerPixelRatio * .38)),
    selects: puddles.filter((puddle) => !puddle.planar).map((puddle) => puddle.water)
  });
  ssrPass.maxDistance = 18;
  ssrPass.thickness = .025;
  ssrPass.opacity = .28;
  ssrPass.enabled = false;
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), .14, .2, 1.18);
  const bokehPass = new BokehPass(scene, camera, {
    focus: 12,
    aperture: .000006,
    maxblur: .0005
  });
  const motionBlurPass = new AfterimagePass(.12);
  motionBlurPass.enabled = false;
  bokehPass.enabled = false;
  const fxaaPass = new ShaderPass(FXAAShader);
  const gammaPass = new ShaderPass(GammaCorrectionShader);
  composer.addPass(renderPass);
  composer.addPass(ssaoPass);
  composer.addPass(ssrPass);
  composer.addPass(bloomPass);
  composer.addPass(bokehPass);
  composer.addPass(motionBlurPass);
  composer.addPass(fxaaPass);
  composer.addPass(gammaPass);

  function resizePostProcessing() {
    composer.setSize(innerWidth, innerHeight);
    ssaoPass.setSize(
      Math.round(innerWidth * composerPixelRatio * .65),
      Math.round(innerHeight * composerPixelRatio * .65)
    );
    ssrPass.setSize(
      Math.max(160, Math.round(innerWidth * composerPixelRatio * .32)),
      Math.max(160, Math.round(innerHeight * composerPixelRatio * .32))
    );
    fxaaPass.material.uniforms.resolution.value.set(
      1 / (innerWidth * composerPixelRatio),
      1 / (innerHeight * composerPixelRatio)
    );
  }
  resizePostProcessing();

  renderer.shadowMap.needsUpdate = true;

  animate();
})();
