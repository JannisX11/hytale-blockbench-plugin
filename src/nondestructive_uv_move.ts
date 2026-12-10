//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "./cleanup";
import { FORMAT_IDS, isHytaleFormat } from "./formats";
import { applyUVGroupRotation, captureUVGroupRotation, getUVGroupFaceKeys, UVGroupRotation } from "./uv_group_rotation";
import { getUVSiblings } from "./uv_link_variants";

interface LinkedSession {
    texture: Texture;
    // Texture whose faces define the layout; differs from texture for linked variants
    source: Texture;
    originalCanvas: HTMLCanvasElement;
    faceLayerMap: Map<string, TextureLayer>;
    baseLayer: TextureLayer;
}

let activeSession: LinkedSession | null = null;
// Sessions of the variants that follow the active texture's layout
let linkedSessions: LinkedSession[] = [];
let insideUndoRedo = false;

interface LayerSnapshot {
    canvas: HTMLCanvasElement;
}

// With UV link, the turned faces' pixels as layers captured when a rotation starts, in every linked variant
interface LayerRotation {
    snapshots: Map<LinkedSession, Map<string, LayerSnapshot>>;
    keys: Set<string>;
    // Angle the faces were last turned to
    degrees: number;
}

// Rotation slider in use: faces captured on press, turned by how far the slider moved since then
let sliderRotation: { group: UVGroupRotation | null; start: number; layers: LayerRotation | null } | null = null;

function shouldUseLinkedMode(): boolean {
    return !!(
        FORMAT_IDS.includes(Format.id) &&
        (BarItems as any).move_texture_with_uv?.value &&
        (UVEditor as any).vue?.texture
    );
}

function getPixelFactors(texture: Texture): [number, number] {
    return [
        texture.width / texture.getUVWidth(),
        texture.height / texture.getUVHeight()
    ];
}

function allSessions(): LinkedSession[] {
    return activeSession ? [activeSession, ...linkedSessions] : [];
}

// Variants to carry along: those of the running session, or the texture's UV siblings for a new one
function getLinkedTextures(texture: Texture): Texture[] {
    if (activeSession?.texture === texture) return linkedSessions.map(s => s.texture);
    return getUVSiblings(texture);
}

function faceKey(cubeUuid: string, fkey: string): string {
    return `${cubeUuid}:${fkey}`;
}

function getFacePixelRect(face: CubeFace, factorX: number, factorY: number) {
    let rect = face.getBoundingRect();
    let x = Math.floor(rect.ax * factorX);
    let y = Math.floor(rect.ay * factorY);
    let w = Math.ceil(rect.bx * factorX) - x;
    let h = Math.ceil(rect.by * factorY) - y;
    return { x, y, w, h };
}

function getBoxUVPixelRect(cube: Cube, factorX: number, factorY: number) {
    let size = cube.size(undefined, (Format as any).box_uv_float_size != true);
    let uvW = size[2] + size[0] + (size[1] ? size[2] : 0) + size[0];
    let uvH = size[2] + size[1];
    let x = Math.floor(cube.uv_offset[0] * factorX);
    let y = Math.floor(cube.uv_offset[1] * factorY);
    let w = Math.ceil((cube.uv_offset[0] + uvW) * factorX) - x;
    let h = Math.ceil((cube.uv_offset[1] + uvH) * factorY) - y;
    return { x, y, w, h };
}

/** A canvas kept in CPU memory like Blockbench's texture and layer canvases: drawing a GPU canvas into those reads it back, one sync per layer */
function createCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    let canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return [canvas, canvas.getContext('2d', { willReadFrequently: true })!];
}

function snapshotCanvas(texture: Texture): HTMLCanvasElement {
    let [canvas, ctx] = createCanvas(texture.width, texture.height);
    ctx.drawImage(texture.canvas, 0, 0);
    return canvas;
}

function sessionFromLayers(texture: Texture, source: Texture): LinkedSession {
    let layers = (texture as any).layers as TextureLayer[];
    let baseLayer = layers[0];

    // Snapshot the composited canvas as the "original" for this rebuilt session
    (texture as any).updateLayerChanges(false);
    let originalCanvas = snapshotCanvas(texture);

    // Rebuild faceLayerMap from layer names (set during ensureFaceLayer)
    let faceLayerMap = new Map<string, TextureLayer>();
    for (let i = 1; i < layers.length; i++) {
        let layer = layers[i];
        if (layer.name && layer.name.includes(':')) {
            faceLayerMap.set(layer.name, layer);
        }
    }

    return {
        texture,
        source,
        originalCanvas,
        faceLayerMap,
        baseLayer,
    };
}

/** Whether a face layer no longer lines up with its face: its UV was edited without UV link, or the face is gone */
function hasStaleLayers(session: LinkedSession): boolean {
    let [factorX, factorY] = getPixelFactors(session.texture);
    let cubes = new Map(Cube.all.map(cube => [cube.uuid, cube]));
    return [...session.faceLayerMap].some(([key, layer]) => !layerMatchesFace(key, layer));

    function layerMatchesFace(key: string, layer: TextureLayer): boolean {
        let split = key.lastIndexOf(':');
        let cube = cubes.get(key.slice(0, split));
        let fkey = key.slice(split + 1);
        if (!cube || cube.box_uv !== (fkey === '__box__')) return false;

        let offset: number[], rect: PixelRect;
        if (cube.box_uv) {
            offset = cube.uv_offset;
            rect = getBoxUVPixelRect(cube, factorX, factorY);
        } else {
            let face = cube.faces[fkey as CubeFaceDirection];
            if (!face || face.texture === null || face.getTexture() !== session.source) return false;
            let bounds = face.getBoundingRect();
            offset = [bounds.ax, bounds.ay];
            rect = getFacePixelRect(face, factorX, factorY);
        }
        // Same rounding as syncLayerOffsets; sizes may differ by a pixel where the UV isn't on the pixel grid
        return layer.offset[0] === Math.round(offset[0] * factorX)
            && layer.offset[1] === Math.round(offset[1] * factorY)
            && Math.abs(layer.canvas.width - rect.w) <= 1
            && Math.abs(layer.canvas.height - rect.h) <= 1;
    }
}

/** The texture's linked session, with its variants'; call inside an undo edit that holds them all */
function ensureSession(texture: Texture, linked: Texture[]): LinkedSession {
    let session = getSession(texture, linked);
    // Out of step with the faces, their layers would jump back onto them: keep the textures as shown and start over
    if (allSessions().some(hasStaleLayers)) {
        teardownSession();
        session = getSession(texture, linked);
    }
    return session;
}

function getSession(texture: Texture, linked: Texture[]): LinkedSession {
    if (activeSession && activeSession.texture === texture) return activeSession;
    if (activeSession && activeSession.texture !== texture) {
        bakeSession();
    }
    activeSession = newSession(texture, texture);
    linkedSessions = linked.map(t => newSession(t, texture));
    return activeSession;
}

/** Texture.activateLayers without its interface refresh, which lays out every panel: refreshLayerPanels does that once the edit ends */
function enableLayers(texture: Texture) {
    texture.layers_enabled = true;
    if (texture.layers.length) return;
    let layer = new TextureLayer({}, texture);
    layer.setSize(texture.width, texture.height);
    layer.ctx.putImageData(texture.ctx.getImageData(0, 0, texture.width, texture.height), 0, 0);
    layer.addForEditing();
}

// A shown texture got its layers without the interface refresh
let layerPanelsStale = false;

function refreshLayerPanels() {
    if (!layerPanelsStale) return;
    layerPanelsStale = false;
    updateInterfacePanels();
    BARS.updateConditions();
}

function newSession(texture: Texture, source: Texture): LinkedSession {
    // Layers already active (e.g. after redo) — rebuild session from existing layers
    if ((texture as any).layers_enabled) {
        return sessionFromLayers(texture, source);
    }

    let originalCanvas = snapshotCanvas(texture);

    enableLayers(texture);
    if (texture === source || texture === Texture.selected) layerPanelsStale = true;
    let baseLayer = (texture as any).layers[0] as TextureLayer;

    return {
        texture,
        source,
        originalCanvas,
        faceLayerMap: new Map(),
        baseLayer,
    };
}

// Hands the session to a linked variant when it becomes the displayed texture, keeping every layer
function switchSessionTo(texture: Texture): boolean {
    let next = linkedSessions.find(s => s.texture === texture);
    if (!activeSession || !next) return false;
    linkedSessions = [activeSession, ...linkedSessions.filter(s => s !== next)];
    activeSession = next;
    for (let s of allSessions()) s.source = texture;
    return true;
}

function rectsOverlap(
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number }
): boolean {
    return a.x < b.x + b.w && a.x + a.w > b.x &&
           a.y < b.y + b.h && a.y + a.h > b.y;
}

type PixelRect = { x: number; y: number; w: number; h: number };

/** Pixel rects of the visible faces that aren't dragged, with their face to check the texture of only where a rect overlaps */
function getNonDraggedRects(draggedKeys: Set<string>, factorX: number, factorY: number) {
    let rects: { rect: PixelRect; face?: CubeFace }[] = [];
    for (let cube of Cube.all) {
        if (!cube.visibility) continue;
        if ((cube as any).box_uv) {
            let key = faceKey(cube.uuid, '__box__');
            if (draggedKeys.has(key)) continue;
            rects.push({ rect: getBoxUVPixelRect(cube, factorX, factorY) });
        } else {
            for (let fkey in cube.faces) {
                let face = cube.faces[fkey as CubeFaceDirection];
                if (face.texture === null) continue;
                let key = faceKey(cube.uuid, fkey);
                if (draggedKeys.has(key)) continue;
                rects.push({ rect: getFacePixelRect(face, factorX, factorY), face });
            }
        }
    }
    return rects;
}

function ensureFaceLayer(
    session: LinkedSession,
    cube: Cube,
    layerKey: string,
    pixelRect: PixelRect,
    overlappingRects: PixelRect[] = []
) {
    if (session.faceLayerMap.has(layerKey)) return;
    if (pixelRect.w <= 0 || pixelRect.h <= 0) return;

    let layer = new TextureLayer(
        { offset: [pixelRect.x, pixelRect.y] } as any,
        session.texture
    );
    layer.setSize(pixelRect.w, pixelRect.h);

    // Read from original snapshot — base layer may already have holes from earlier extractions
    layer.ctx.drawImage(
        session.originalCanvas,
        pixelRect.x, pixelRect.y,
        pixelRect.w, pixelRect.h,
        0, 0,
        pixelRect.w, pixelRect.h
    );

    let baseOffX = session.baseLayer.offset[0];
    let baseOffY = session.baseLayer.offset[1];

    // Clear dragged area from base layer
    session.baseLayer.ctx.clearRect(
        pixelRect.x - baseOffX, pixelRect.y - baseOffY,
        pixelRect.w, pixelRect.h
    );

    // Restore only the intersection areas where non-dragged faces sit
    for (let other of overlappingRects) {
        let ix = Math.max(pixelRect.x, other.x);
        let iy = Math.max(pixelRect.y, other.y);
        let iw = Math.min(pixelRect.x + pixelRect.w, other.x + other.w) - ix;
        let ih = Math.min(pixelRect.y + pixelRect.h, other.y + other.h) - iy;
        if (iw <= 0 || ih <= 0) continue;
        session.baseLayer.ctx.drawImage(
            session.originalCanvas,
            ix, iy, iw, ih,
            ix - baseOffX, iy - baseOffY, iw, ih
        );
    }

    layer.name = layerKey;
    layer.addForEditing();
    session.faceLayerMap.set(layerKey, layer);
}

function createLayersForDraggedFaces(
    session: LinkedSession,
    elements: OutlinerElement[]
) {
    let texture = session.source;
    let [factorX, factorY] = getPixelFactors(session.texture);

    // Collect all dragged face keys first for overlap detection
    let draggedKeys = new Set<string>();
    for (let el of elements) {
        if (!(el instanceof Cube)) continue;
        if ((el as any).box_uv) {
            draggedKeys.add(faceKey(el.uuid, '__box__'));
        } else {
            let selectedFaces = UVEditor.getSelectedFaces(el);
            for (let fkey of selectedFaces) {
                let face = el.faces[fkey as CubeFaceDirection];
                if (!face || face.texture === null) continue;
                if ((face as any).getTexture() !== texture) continue;
                draggedKeys.add(faceKey(el.uuid, fkey));
            }
        }
    }

    // Gathered once, and only when a face still needs its layer; the texture lookup is slow, so only overlapping faces get it
    let otherRects: ReturnType<typeof getNonDraggedRects> | undefined;
    // In Hytale formats a face's texture follows from its cube and texture value, so faces sharing both are looked up once
    let textures = new Map<string, ReturnType<CubeFace['getTexture']>>();
    let hasTexture = (face: CubeFace) => {
        let key = face.cube.uuid + ':' + face.texture;
        if (!textures.has(key)) textures.set(key, face.getTexture());
        return textures.get(key) === texture;
    };
    let getOverlaps = (key: string, pixelRect: PixelRect) => {
        if (session.faceLayerMap.has(key)) return [];
        otherRects ??= getNonDraggedRects(draggedKeys, factorX, factorY);
        return otherRects
            .filter(other => rectsOverlap(pixelRect, other.rect) && (!other.face || hasTexture(other.face)))
            .map(other => other.rect);
    };

    for (let el of elements) {
        if (!(el instanceof Cube)) continue;

        if ((el as any).box_uv) {
            let key = faceKey(el.uuid, '__box__');
            let pixelRect = getBoxUVPixelRect(el, factorX, factorY);
            ensureFaceLayer(session, el, key, pixelRect, getOverlaps(key, pixelRect));
        } else {
            let selectedFaces = UVEditor.getSelectedFaces(el);
            for (let fkey of selectedFaces) {
                let face = el.faces[fkey as CubeFaceDirection];
                if (!face || face.texture === null) continue;
                if ((face as any).getTexture() !== texture) continue;

                let key = faceKey(el.uuid, fkey);
                let pixelRect = getFacePixelRect(face, factorX, factorY);
                ensureFaceLayer(session, el, key, pixelRect, getOverlaps(key, pixelRect));
            }
        }
    }

}

function bringDraggedLayersToTop(
    session: LinkedSession,
    elements: OutlinerElement[]
) {
    let draggedLayers: TextureLayer[] = [];
    for (let el of elements) {
        if (!(el instanceof Cube)) continue;
        if ((el as any).box_uv) {
            let layer = session.faceLayerMap.get(faceKey(el.uuid, '__box__'));
            if (layer) draggedLayers.push(layer);
        } else {
            let selectedFaces = UVEditor.getSelectedFaces(el);
            for (let fkey of selectedFaces) {
                let layer = session.faceLayerMap.get(faceKey(el.uuid, fkey));
                if (layer) draggedLayers.push(layer);
            }
        }
    }
    let layers = session.texture.layers;
    for (let layer of draggedLayers) {
        let idx = layers.indexOf(layer);
        if (idx > -1) layers.splice(idx, 1);
    }
    layers.push(...draggedLayers);
}

function syncLayerOffsets(
    session: LinkedSession,
    elements: OutlinerElement[]
) {
    let [factorX, factorY] = getPixelFactors(session.texture);

    for (let el of elements) {
        if (!(el instanceof Cube)) continue;

        if ((el as any).box_uv) {
            let key = faceKey(el.uuid, '__box__');
            let layer = session.faceLayerMap.get(key);
            if (layer) {
                layer.offset[0] = Math.round(el.uv_offset[0] * factorX);
                layer.offset[1] = Math.round(el.uv_offset[1] * factorY);
            }
        } else {
            let selectedFaces = UVEditor.getSelectedFaces(el);
            for (let fkey of selectedFaces) {
                let key = faceKey(el.uuid, fkey);
                let layer = session.faceLayerMap.get(key);
                if (!layer) continue;

                let face = el.faces[fkey as CubeFaceDirection];
                let rect = face.getBoundingRect();
                layer.offset[0] = Math.round(rect.ax * factorX);
                layer.offset[1] = Math.round(rect.ay * factorY);
            }
        }
    }
}

function flattenTexture(texture: Texture) {
    if (!(texture as any).layers_enabled) return;

    (texture as any).updateLayerChanges(true);

    let [composited, composited_ctx] = createCanvas(texture.width, texture.height);
    composited_ctx.drawImage(texture.canvas, 0, 0);

    while ((texture as any).layers.length) {
        (texture as any).layers[0].remove(false);
    }
    (texture as any).layers_enabled = false;
    (texture as any).selected_layer = null;

    let ctx = (texture as any).ctx as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, texture.width, texture.height);
    ctx.drawImage(composited, 0, 0);
    (texture as any).updateChangesAfterEdit();
}

function bakeSession() {
    if (!activeSession) return;
    let textures = allSessions().map(s => s.texture);

    Undo.initEdit({ textures, bitmap: true });
    textures.forEach(flattenTexture);
    Undo.finishEdit('Bake linked UV layout');
    activeSession = null;
    linkedSessions = [];
}

function teardownSession() {
    if (!activeSession) return;
    let textures = allSessions().map(s => s.texture);
    activeSession = null;
    linkedSessions = [];
    textures.forEach(flattenTexture);
}

function rotateCanvasByDegrees(source: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
    let norm = ((degrees % 360) + 360) % 360;
    let sw = source.width, sh = source.height;
    let quarter = norm === 90 || norm === 270;
    let [result, ctx] = createCanvas(quarter ? sh : sw, quarter ? sw : sh);
    if (norm === 0) {
        ctx.drawImage(source, 0, 0);
        return result;
    }
    ctx.translate(result.width / 2, result.height / 2);
    ctx.rotate(-norm * Math.PI / 180);
    ctx.drawImage(source, -sw / 2, -sh / 2);
    return result;
}

function captureLayerSnapshotsForRotation(session: LinkedSession): Map<string, LayerSnapshot> {
    let snapshots = new Map<string, LayerSnapshot>();
    for (let el of UVEditor.getMappableElements()) {
        if (!(el instanceof Cube)) continue;
        for (let fkey of UVEditor.getSelectedFaces(el)) {
            let key = faceKey(el.uuid, fkey);
            let layer = session.faceLayerMap.get(key);
            if (!layer) continue;
            let [canvas, ctx] = createCanvas(layer.canvas.width, layer.canvas.height);
            ctx.drawImage(layer.canvas, 0, 0);
            snapshots.set(key, { canvas });
        }
    }
    return snapshots;
}

/** With UV link, lifts the faces' pixels into layers, in every linked variant, so they can follow the rotation; the open undo edit must hold the displayed texture */
function beginLayerRotation(group: UVGroupRotation): LayerRotation | null {
    let texture = UVEditor.texture;
    if (!shouldUseLinkedMode() || !texture) return null;
    let elements = UVEditor.getMappableElements();
    let linked = getLinkedTextures(texture);
    linked.forEach(t => Undo.current_save?.addTexture(t));
    ensureSession(texture, linked);
    allSessions().forEach(s => createLayersForDraggedFaces(s, elements));
    let snapshots = new Map(allSessions().map(s => [s, captureLayerSnapshotsForRotation(s)]));
    return { snapshots, keys: getUVGroupFaceKeys(group), degrees: 0 };
}

/** Turns the captured faces, and with UV link their pixels, by `degrees` from where the rotation started */
function rotateUVGroup(group: UVGroupRotation, layers: LayerRotation | null, degrees: number) {
    applyUVGroupRotation(group, degrees);
    if (layers) {
        layers.degrees = degrees;
        applyLayerRotations(layers.snapshots, key => layers.keys.has(key) ? degrees : 0, true);
        UVEditor.texture?.updateLayerChanges(false);
    }
}

/** Brings the variants to the rotation's final angle and commits every texture's layers */
function finishLayerRotation(layers: LayerRotation | null) {
    if (!layers) return;
    let variants = new Map([...layers.snapshots].filter(([session]) => session !== activeSession));
    applyLayerRotations(variants, key => layers.keys.has(key) ? layers.degrees : 0);
    layers.snapshots.forEach((_, session) => session.texture.updateLayerChanges(true));
}

// While rotating, only the displayed texture's layers are redrawn: the variants aren't shown, so they follow once at the end
function applyLayerRotations(
    snapshots: Map<LinkedSession, Map<string, LayerSnapshot>>,
    getDegrees: (key: string) => number,
    live = false
) {
    for (let [session, session_snapshots] of snapshots) {
        if (live && session !== activeSession) continue;
        for (let [key, snapshot] of session_snapshots) {
            let layer = session.faceLayerMap.get(key);
            if (!layer) continue;
            let degrees = getDegrees(key);
            let rotated = rotateCanvasByDegrees(snapshot.canvas, degrees);
            layer.setSize(rotated.width, rotated.height);
            layer.ctx.drawImage(rotated, 0, 0);
        }
        syncLayerOffsets(session, UVEditor.getMappableElements());
    }
}

// Corner-drag rotation for Hytale formats: each face turns on top of its own rotation, several faces as one group, with UV link the pixels follow
function hytaleRotateFace(this: any, event: MouseEvent | TouchEvent, group: UVGroupRotation) {
    let me = event as MouseEvent;
    if (me.which === 2 || me.which === 3) return;
    event.stopPropagation();
    (window as any).convertTouchEvent(event);

    let elements = UVEditor.getMappableElements();
    let texture = UVEditor.texture;
    let linked = shouldUseLinkedMode() && !!texture;

    Undo.initEdit({
        elements,
        uv_only: true,
        bitmap: linked,
        textures: linked && texture ? [texture] : undefined
    });
    let layers = beginLayerRotation(group);

    let frameOffset = ($ as any)(this.$refs.frame).offset();
    let pixelSize = UVEditor.getUVPixelSize();
    let centerOnScreen = [
        group.center[0] * pixelSize + frameOffset.left,
        group.center[1] * pixelSize + frameOffset.top,
    ];

    let lastAngle: number | undefined;
    let originalAngle: number | undefined;
    let cumulativeRotation = 0;
    let scope = this;
    let dragging = false;

    let drag = (e1: Event) => {
        (window as any).convertTouchEvent(e1);
        let me1 = e1 as MouseEvent;
        let angle = Math.atan2(
            me1.clientY - centerOnScreen[1],
            me1.clientX - centerOnScreen[0],
        );
        angle = Math.round(Math.radToDeg(angle) / 90) * 90;
        if (originalAngle === undefined) originalAngle = angle;
        angle -= originalAngle;
        if (lastAngle === undefined) lastAngle = angle;
        if (Math.abs(angle - lastAngle) > 300) lastAngle = angle;

        if (angle !== lastAngle) {
            scope.helper_lines.x = scope.helper_lines.y = -1;
            let rotationStep = 90 * Math.sign(lastAngle - angle);
            cumulativeRotation = (cumulativeRotation + rotationStep + 360) % 360;

            rotateUVGroup(group, layers, cumulativeRotation);

            lastAngle = angle;
            UVEditor.loadData();
            (UVEditor as any).vue.$forceUpdate();
            Canvas.updateView({ elements, element_aspects: { uv: true } });
            scope.dragging_uv = true;
            dragging = true;
        }
    };

    let stop = () => {
        (window as any).removeEventListeners(document, 'mousemove touchmove', drag);
        (window as any).removeEventListeners(document, 'mouseup touchend', stop);
        scope.helper_lines.x = scope.helper_lines.y = -1;
        if (dragging) {
            finishLayerRotation(layers);
            UVEditor.disableAutoUV();
            Undo.finishEdit('Rotate UV');
            setTimeout(() => scope.dragging_uv = false, 10);
        } else {
            Undo.cancelEdit();
        }
    };

    (window as any).addEventListeners(document, 'mousemove touchmove', drag);
    (window as any).addEventListeners(document, 'mouseup touchend', stop);
}

// UVs of the dragged faces (box UV cubes by their offset), to put them back for a moment
type DraggedUVs = [number[], number[]][];

function captureDraggedUVs(elements: OutlinerElement[]): DraggedUVs {
    let uvs: DraggedUVs = [];
    for (let el of elements) {
        if (!(el instanceof Cube)) continue;
        if (el.box_uv) {
            uvs.push([el.uv_offset, el.uv_offset.slice()]);
        } else {
            for (let fkey of UVEditor.getSelectedFaces(el)) {
                let face = el.faces[fkey as CubeFaceDirection];
                if (face) uvs.push([face.uv, face.uv.slice()]);
            }
        }
    }
    return uvs;
}

function restoreDraggedUVs(uvs: DraggedUVs) {
    for (let [target, values] of uvs) {
        values.forEach((value, i) => target[i] = value);
    }
}

function linkedDragFace(this: any, element: any, face_key: string | null, event: MouseEvent | TouchEvent) {
    if ((event as MouseEvent).which == 2 || (event as MouseEvent).which == 3) return;

    if (element && !element.selected) {
        element.select(event);
        UVEditor.getSelectedFaces(element, true).empty();
    }

    let me = event as any;
    let addToSelection = me.shiftKey || me.ctrlOrCmd || (Pressing as any).overrides?.shift || (Pressing as any).overrides?.ctrl;

    // Only clear other elements' selections when clicking an unselected face
    if (element && face_key && !addToSelection) {
        let currentFaces = UVEditor.getSelectedFaces(element);
        if (!currentFaces.includes(face_key)) {
            for (let el of UVEditor.getMappableElements()) {
                if (el === element) continue;
                let faces = UVEditor.getSelectedFaces(el, true);
                if (faces?.length) (faces as any).empty?.() || faces.splice(0);
            }
        }
    }

    if (element && face_key) this.selectFace(element, face_key, event, true);
    let elements: OutlinerElement[] = UVEditor.getMappableElements();
    let texture = this.texture as Texture;
    if (!texture) return;
    let linked = getLinkedTextures(texture);

    Undo.initEdit({ elements, uv_only: true });

    let started = false;
    let session: LinkedSession | undefined;
    let startUVs: DraggedUVs | undefined;

    this.drag({
        event,
        snap: UVEditor.isBoxUV() ? 1 : undefined,
        onDrag: (diff_x: number, diff_y: number) => {
            if (!started) {
                started = true;

                // Capture state BEFORE activating layers so undo fully reverts
                Undo.initEdit({
                    elements,
                    uv_only: true,
                    bitmap: true,
                    textures: [texture, ...linked]
                });

                session = ensureSession(texture, linked);
                // Variants aren't shown while dragging: their new layers are lifted on release, from where the faces started
                startUVs = captureDraggedUVs(elements);
                createLayersForDraggedFaces(session, elements);
                bringDraggedLayersToTop(session, elements);
            }

            // Clamping (cube-only, no mesh support needed)
            elements.forEach((el: any) => {
                if (el.box_uv) {
                    let size = el.size(undefined, (Format as any).box_uv_float_size != true);
                    let uv_size = [
                        size[2] + size[0] + (size[1] ? size[2] : 0) + size[0],
                        size[2] + size[1],
                    ];
                    if (UVEditor.isUVClamped()) {
                        diff_x = Math.clamp(diff_x, -el.uv_offset[0] - (size[1] ? 0 : size[2]), UVEditor.getUVWidth() - el.uv_offset[0] - uv_size[0]);
                        diff_y = Math.clamp(diff_y, -el.uv_offset[1] - (size[0] ? 0 : size[2]), UVEditor.getUVHeight() - el.uv_offset[1] - uv_size[1]);
                    }
                } else {
                    if (UVEditor.isUVClamped()) {
                        UVEditor.getSelectedFaces(el).forEach((key: string) => {
                            let face = el.faces[key];
                            if (face && el.getTypeBehavior?.('cube_faces') && face.texture !== null) {
                                diff_x = Math.clamp(diff_x, -face.uv[0], UVEditor.getUVWidth() - face.uv[0]);
                                diff_y = Math.clamp(diff_y, -face.uv[1], UVEditor.getUVHeight() - face.uv[1]);
                                diff_x = Math.clamp(diff_x, -face.uv[2], UVEditor.getUVWidth() - face.uv[2]);
                                diff_y = Math.clamp(diff_y, -face.uv[3], UVEditor.getUVHeight() - face.uv[3]);
                            }
                        });
                    }
                }
            });

            // Apply UV changes
            elements.forEach((el: any) => {
                if (el.box_uv) {
                    el.uv_offset[0] = Math.floor(el.uv_offset[0] + diff_x);
                    el.uv_offset[1] = Math.floor(el.uv_offset[1] + diff_y);
                } else {
                    UVEditor.getSelectedFaces(el).forEach((key: string) => {
                        let face = el.faces[key];
                        if (face instanceof CubeFace && face.texture !== null) {
                            face.uv[0] += diff_x;
                            face.uv[1] += diff_y;
                            face.uv[2] += diff_x;
                            face.uv[3] += diff_y;
                        }
                    });
                }
            });

            // Sync layer positions to new UV coords
            if (session) {
                allSessions().forEach(s => syncLayerOffsets(s, elements));
                (texture as any).updateLayerChanges(false);
            }

            return [diff_x, diff_y];
        },
        onEnd: () => {
            UVEditor.disableAutoUV();
            if (session) {
                if (startUVs && linkedSessions.length) {
                    let endUVs = captureDraggedUVs(elements);
                    restoreDraggedUVs(startUVs);
                    for (let s of linkedSessions) {
                        createLayersForDraggedFaces(s, elements);
                        bringDraggedLayersToTop(s, elements);
                    }
                    restoreDraggedUVs(endUVs);
                    linkedSessions.forEach(s => syncLayerOffsets(s, elements));
                }
                allSessions().forEach(s => s.texture.updateLayerChanges(true));
            }
            Canvas.updateView({ elements, element_aspects: { uv: true } });
            Undo.finishEdit('Move UV');
        },
        onAbort: refreshLayerPanels
    });
}

function getSelectedFaceKey(): string | null {
    if (!activeSession) return null;
    let elements = UVEditor.getMappableElements();
    for (let el of elements) {
        if (!(el instanceof Cube)) continue;
        let selected = UVEditor.getSelectedFaces(el);
        if (selected.length) {
            if ((el as any).box_uv) {
                return faceKey(el.uuid, '__box__');
            }
            return faceKey(el.uuid, selected[0]);
        }
    }
    return null;
}

function moveFaceLayer(direction: 1 | -1) {
    if (!activeSession) return;
    let key = getSelectedFaceKey();
    if (!key) return;
    let face_key = key;
    let sessions = allSessions().filter(s => {
        let layer = s.faceLayerMap.get(face_key);
        let layers = s.texture.layers;
        let targetIdx = layer ? layers.indexOf(layer) + direction : -1;
        // Don't swap with the base layer (index 0)
        return targetIdx >= 1 && targetIdx < layers.length;
    });
    if (!sessions.length) return;

    Undo.initEdit({ textures: sessions.map(s => s.texture), bitmap: true });
    for (let s of sessions) {
        let layers = s.texture.layers;
        let idx = layers.indexOf(s.faceLayerMap.get(face_key)!);
        [layers[idx], layers[idx + direction]] = [layers[idx + direction], layers[idx]];
        s.texture.updateLayerChanges(true);
    }
    Undo.finishEdit('Reorder UV face layer');
}

export function setupNondestructiveUVMove() {
    // Override UVEditor.vue.dragFace to intercept linked UV mode
    let vue = (UVEditor as any).vue;
    let originalDragFace = vue.dragFace;

    vue.dragFace = function (element: any, face_key: string | null, event: MouseEvent | TouchEvent) {
        if (shouldUseLinkedMode()) {
            return linkedDragFace.call(this, element, face_key, event);
        }
        return originalDragFace.call(this, element, face_key, event);
    };
    track({
        delete() {
            vue.dragFace = originalDragFace;
        }
    });

    // In Hytale formats every UV rotation (corner drag, slider, Rotation menu) turns each face on top of its own rotation,
    // several faces as one group, with UV link the pixels follow

    let originalRotateFace = vue.rotateFace;
    vue.rotateFace = function (event: MouseEvent | TouchEvent) {
        if (isHytaleFormat()) {
            let group = captureUVGroupRotation();
            if (group) return hytaleRotateFace.call(this, event, group);
            // Nothing shown to turn; with UV link the stock rotation would paint into the texture itself
            if (shouldUseLinkedMode()) return;
        }
        return originalRotateFace.call(this, event);
    };
    track({
        delete() {
            vue.rotateFace = originalRotateFace;
        }
    });

    let rotationSlider = BarItems.uv_rotation as any;
    let originalRotate = UVEditor.rotate;
    if (rotationSlider) {
        let originalOnBefore = rotationSlider.onBefore;
        let originalOnAfter = rotationSlider.onAfter;

        // Opens the undo edit (with the texture when UV link is on) and captures the faces the slider turns from `start`
        let beginSliderRotation = (start: number, args: any[]) => {
            // A rotation started without a press may never get onAfter: its variants still need their final angle
            if (sliderRotation) finishLayerRotation(sliderRotation.layers);
            originalOnBefore?.apply(rotationSlider, args);
            // Pixels follow through layers, not Blockbench's direct texture rotation
            UVEditor._originalPixels = null;
            let group = captureUVGroupRotation();
            sliderRotation = { group, start, layers: group ? beginLayerRotation(group) : null };
        };

        rotationSlider.onBefore = function (...args: any[]) {
            if (!isHytaleFormat()) return originalOnBefore?.apply(this, args);
            beginSliderRotation(parseInt(rotationSlider.get()) || 0, args);
        };

        rotationSlider.onAfter = function (...args: any[]) {
            finishLayerRotation(sliderRotation?.layers ?? null);
            sliderRotation = null;
            return originalOnAfter?.apply(this, args);
        };

        // The slider sets the angle by how far it moved, so faces keep their rotations relative to each other
        UVEditor.rotate = function (...args: number[]) {
            if (args.length || !isHytaleFormat()) return originalRotate.apply(UVEditor, args);
            // Arrow keys on the focused slider change it without a press: start from the angle it showed
            if (!sliderRotation) beginSliderRotation(UVEditor.getReferenceFace()?.rotation || 0, []);
            let { group, start, layers } = sliderRotation!;
            if (!group) return originalRotate.apply(UVEditor, args);

            let value = parseInt(rotationSlider.get()) || 0;
            rotateUVGroup(group, layers, value - start);
            UVEditor.loadData();
            // loadData shows the reference face's angle, which may not be one of the turned faces
            rotationSlider.set(value);
        };

        track({
            delete() {
                rotationSlider.onBefore = originalOnBefore;
                rotationSlider.onAfter = originalOnAfter;
                UVEditor.rotate = originalRotate;
            }
        });
    }

    // Rotation menu: the reference face gets the chosen angle and every other face turns by as much
    let originalSetRotation = UVEditor.setRotation;
    UVEditor.setRotation = function (value: number | string) {
        let group = captureUVGroupRotation();
        if (!group) return originalSetRotation.call(UVEditor, value);

        let reference = UVEditor.getReferenceFace();
        let start = (group.faces.find(({ face }) => face === reference) ?? group.faces[0]).rotation;
        let texture = UVEditor.texture;
        let layers: LayerRotation | null = null;
        if (shouldUseLinkedMode() && texture && Undo.current_save) {
            // The menu's undo edit holds no pixels: reopen it with the texture before they move into layers
            Undo.cancelEdit();
            Undo.initEdit({ elements: UVEditor.getMappableElements(), uv_only: true, bitmap: true, textures: [texture] });
            layers = beginLayerRotation(group);
        }
        rotateUVGroup(group, layers, parseInt(String(value)) - start);
        finishLayerRotation(layers);
        UVEditor.loadData();
    };
    track({
        delete() {
            UVEditor.setRotation = originalSetRotation;
        }
    });

    // Bake action — placed in UV editor toolbar
    let bakeAction = new Action('hytale_bake_uv_texture', {
        name: 'Bake UV Layout',
        icon: 'layers_clear',
        category: 'uv',
        condition: { formats: FORMAT_IDS, modes: ['edit'] },
        click: () => bakeAll()
    });
    track(bakeAction);
    (Toolbars as any).uv_editor?.add(bakeAction, 2);

    // Depth ordering actions
    let moveUpAction = new Action('hytale_uv_face_up', {
        name: 'Move UV Face Up',
        icon: 'arrow_upward',
        category: 'uv',
        condition: { formats: FORMAT_IDS, modes: ['edit'] },
        click: () => moveFaceLayer(1)
    });
    track(moveUpAction);
    (Toolbars as any).uv_editor?.add(moveUpAction, 3);

    let moveDownAction = new Action('hytale_uv_face_down', {
        name: 'Move UV Face Down',
        icon: 'arrow_downward',
        category: 'uv',
        condition: { formats: FORMAT_IDS, modes: ['edit'] },
        click: () => moveFaceLayer(-1)
    });
    track(moveDownAction);
    (Toolbars as any).uv_editor?.add(moveDownAction, 4);

    // On undo/redo, just discard session state
    function onUndoRedo() {
        insideUndoRedo = true;
        activeSession = null;
        linkedSessions = [];
        insideUndoRedo = false;
    }
    track(Blockbench.on('finished_edit', refreshLayerPanels));
    let undoListener = Blockbench.on('undo' as any, onUndoRedo);
    track(undoListener);

    let redoListener = Blockbench.on('redo' as any, onUndoRedo);
    track(redoListener);

    // Bakes every layered texture, with or without a session, as one undo step
    function bakeAll() {
        activeSession = null;
        linkedSessions = [];
        let textures = Texture.all.filter(tex => tex.layers_enabled);
        if (!textures.length) return;
        Undo.initEdit({ textures, bitmap: true });
        textures.forEach(flattenTexture);
        Undo.finishEdit('Bake linked UV layout');
    }

    // Auto-bake on texture switch (skip during undo/redo)
    let unwatchTexture: (() => void) | null = null;
    function setupTextureWatcher() {
        if (unwatchTexture) unwatchTexture();
        let vueInst = (UVEditor as any).vue;
        if (vueInst?.$watch) {
            unwatchTexture = vueInst.$watch('texture', (texture: Texture | undefined) => {
                if (insideUndoRedo) return;
                if (texture && switchSessionTo(texture)) return;
                // Other textures keep their layers; the next edit on them rebuilds their session
                activeSession = null;
                linkedSessions = [];
            });
        }
    }
    setupTextureWatcher();
    track({
        delete() {
            if (unwatchTexture) unwatchTexture();
        }
    });

    // Auto-bake on mode switch (skip during undo/redo)
    let modeListener = Blockbench.on('select_mode', () => {
        if (insideUndoRedo) return;
        bakeAll();
    });
    track(modeListener);

    // Cleanup on unload
    track({
        delete() {
            try { teardownSession(); } catch (_) { /* ignore */ }
        }
    });
}
