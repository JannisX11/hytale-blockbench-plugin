//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";

type FaceState = {
    face: CubeFace
    uv: number[]
}
type LinkedEdit = {
    save: UndoSave
    siblings: Texture[]
    faces: FaceState[]
}

let setting: Setting | undefined;

// Textures that follow this one's UV edits: the same attachment's or the main model's textures, at the same UV width
export function getUVSiblings(texture: Texture): Texture[] {
    if (!setting?.value || !isHytaleFormat()) return [];
    let attachment_groups = new Set(
        TextureGroup.all.filter(tg => Collection.all.some(c => c.name == tg.name)).map(tg => tg.uuid)
    );
    let group = attachment_groups.has(texture.group) ? texture.group : null;
    return Texture.all.filter(t => {
        if (t == texture || t.error || t.getUVWidth() != texture.getUVWidth()) return false;
        return group ? t.group == group : !attachment_groups.has(t.group);
    });
}

// Flips the pixels of each mirrored face, as Blockbench's mirrorX/mirrorY do on the displayed texture
function mirrorOnSibling(edit: LinkedEdit, sibling: Texture) {
    let factor_x = sibling.width / sibling.getUVWidth();
    let factor_y = sibling.height / sibling.getUVHeight();
    let ctx = sibling.ctx;

    for (let { face, uv } of edit.faces) {
        let flip_x = Math.sign(face.uv[2] - face.uv[0]) * Math.sign(uv[2] - uv[0]) < 0;
        let flip_y = Math.sign(face.uv[3] - face.uv[1]) * Math.sign(uv[3] - uv[1]) < 0;
        if (!flip_x && !flip_y) continue;

        let x = Math.floor(Math.min(uv[0], uv[2]) * factor_x);
        let y = Math.floor(Math.min(uv[1], uv[3]) * factor_y);
        let w = Math.ceil(Math.abs(uv[2] - uv[0]) * factor_x) || 1;
        let h = Math.ceil(Math.abs(uv[3] - uv[1]) * factor_y) || 1;

        let region = document.createElement('canvas');
        region.width = w;
        region.height = h;
        // In CPU memory like the texture's canvas, so drawing it back needs no GPU readback
        region.getContext('2d', { willReadFrequently: true })!.drawImage(sibling.canvas, x, y, w, h, 0, 0, w, h);
        ctx.save();
        ctx.clearRect(x, y, w, h);
        if (flip_x) ctx.setTransform(-1, 0, 0, 1, 2 * x + w, 0);
        else ctx.setTransform(1, 0, 0, -1, 0, 2 * y + h);
        ctx.drawImage(region, x, y);
        ctx.restore();
    }
    sibling.updateChangesAfterEdit();
}

export function setupUVLinkVariants() {
    setting = new Setting('hytale_link_uv_all_textures', {
        name: 'Move All Textures with UV',
        description: 'In Hytale formats, Move Texture with UV also moves the pixels of every other texture that shares the UV layout: all model textures, or all textures of the same attachment',
        category: 'edit',
        type: 'toggle',
        value: true
    });
    track(setting);

    // Moving and rotating are handled by the linked UV session; mirroring goes through Blockbench, so follow it here
    let pending: LinkedEdit | null = null;

    let on_init = Blockbench.on('init_edit', ({ aspects, save }) => {
        pending = null;
        if (!Modes.edit || !aspects.bitmap || !aspects.uv_only || !BarItems.move_texture_with_uv.value) return;

        let texture = UVEditor.texture as Texture | undefined;
        if (!texture || !aspects.textures?.includes(texture)) return;

        let faces: FaceState[] = [];
        for (let element of aspects.elements ?? []) {
            if (!(element instanceof Cube)) continue;
            for (let key in element.faces) {
                let face = element.faces[key as CubeFaceDirection];
                if (face.texture === null || face.getTexture() !== texture) continue;
                faces.push({ face, uv: face.uv.slice() });
            }
        }
        let siblings = getUVSiblings(texture);
        if (!faces.length || !siblings.length) return;

        siblings.forEach(sibling => save.addTexture(sibling));
        pending = { save, siblings, faces };
    });
    track(on_init);

    // Runs before Blockbench stores the edit's result, so the siblings' new pixels land in the same undo step
    let on_finish = Blockbench.on('finish_edit', ({ message }) => {
        let edit = pending;
        pending = null;
        if (!edit || message != 'Mirror UV' || Undo.current_save !== edit.save) return;
        edit.siblings.forEach(sibling => mirrorOnSibling(edit!, sibling));
    });
    track(on_finish);
}
