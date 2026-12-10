//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { AttachmentCollection } from "./attachments";
import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";

// Texture picked in the texture list, with the element selection at that moment
type TexturePick = {texture: Texture, elements: OutlinerElement[]};

export function updateUVSize(texture: Texture) {
    let size = [texture.width, texture.display_height];
    let frames = texture.frameCount;
    if (settings.detect_flipbook_textures.value == false || frames <= 2 || (frames%1)) {
        size[1] = texture.height;
    }
    texture.uv_width = size[0];
    texture.uv_height = size[1];
}

export function setupTextureHandling() {

    let setting = new Setting('preview_selected_texture', {
        name: 'Preview Selected Texture',
        description: 'When selecting a texture in a Hytale format, preview the texture on the model instantly',
        category: 'preview',
        type: 'toggle',
        value: true
    })
    track(setting);

    // UV editor texture the user picked in the texture list, kept while the element selection stays the same
    let picked: TexturePick | null = null;
    // Last texture the UV editor showed, kept when the selection is cleared
    let last_shown: Texture | null = null;

    // Auto-set selected texture: for grouped textures update the collection, otherwise set as default
    let handler = Blockbench.on('select_texture', (arg) => {
        if (!isHytaleFormat()) return;
        let texture = arg.texture as Texture;
        if (Modes.paint) picked = {texture, elements: Outliner.selected.slice()};

        if (setting.value) {
            let texture_group = texture.getGroup() as TextureGroup;
            if (texture_group) {
                let collection = Collection.all.find(c => c.name == texture_group.name) as AttachmentCollection;
                if (collection) {
                    collection.texture = texture.uuid;
                    Canvas.updateAllFaces(texture);
                }
            } else {
                texture.setAsDefaultTexture();
            }
        }
        UVEditor.vue.updateTexture();
    });
    track(handler);

    // Blockbench shows the selected element's texture: with attachments it ignores the texture list, can land on a disabled (null) face, and blanks on deselect
    let vue: UVEditorVue = UVEditor.vue;
    let originalUpdateTexture = vue.updateTexture;
    vue.updateTexture = function (this: UVEditorVue) {
        originalUpdateTexture.call(this);
        if (!isHytaleFormat()) return;

        let texture = getPreferredTexture(this.texture);
        if (texture && texture != this.texture) {
            this.texture = texture;
            if (!UVEditor.isBoxUV() && UVEditor.auto_grid) {
                UVEditor.grid = texture.width / UVEditor.getUVWidth();
            }
            this.layer = texture.selected_layer || null;
            UVEditor.updateSelectionOutline();
            this.updateTextureCanvas();
        }
        if (this.texture instanceof Texture) last_shown = this.texture;
    };
    track({
        delete() {
            vue.updateTexture = originalUpdateTexture;
        }
    });

    function getPreferredTexture(current: Texture | 0 | null): Texture | null {
        if (picked && isPickStillValid(picked)) return picked.texture;
        picked = null;

        if (current === 0) {
            let face_texture = getFirstFaceTexture();
            if (face_texture) return face_texture;
        }
        let nothing_selected = !UVEditor.getMappableElements().length && !TextureMesh.selected.length;
        if (!(current instanceof Texture) && nothing_selected && last_shown && Texture.all.includes(last_shown)) {
            return last_shown;
        }
        return current instanceof Texture ? current : null;
    }
    // First texture on a selected face, else on any face of the selected elements
    function getFirstFaceTexture(): Texture | undefined {
        for (let element of UVEditor.getMappableElements() as Cube[]) {
            let texture = getFirstTextureOf(element);
            if (texture) return texture;
        }
    }
    // Runs on every UV editor update: stops at the first textured face, selected faces first, each face once
    function getFirstTextureOf(element: Cube): Texture | undefined {
        let keys = new Set([...UVEditor.getSelectedFaces(element), ...Object.keys(element.faces)]);
        for (let key of keys) {
            let texture = element.faces[key as CubeFaceDirection]?.getTexture();
            if (texture instanceof Texture) return texture;
        }
    }
    function isPickStillValid(pick: TexturePick): boolean {
        let selection = Outliner.selected;
        return Modes.paint && Texture.all.includes(pick.texture)
            && selection.length == pick.elements.length && selection.every(el => pick.elements.includes(el));
    }

    /*let on_update_select = Blockbench.on('update_texture_selection', (arg) => {
        if (Texture.getDefault()) updateUVSize(Texture.getDefault());
    })
    track(on_update_select);
    */
}
