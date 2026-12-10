//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { AttachmentCollection } from "./attachments";
import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";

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

    // Auto-set selected texture: for grouped textures update the collection, otherwise set as default
    let handler = Blockbench.on('select_texture', (arg) => {
        if (!isHytaleFormat()) return;
        if (setting.value == false) return;

        let texture = arg.texture as Texture;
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
        UVEditor.vue.updateTexture();
    });
    track(handler);

    // Blockbench falls back to a disabled (null) face and hides the UV texture: use the first face that has one
    let vue: UVEditorVue = UVEditor.vue;
    let originalUpdateTexture = vue.updateTexture;
    vue.updateTexture = function (this: UVEditorVue) {
        originalUpdateTexture.call(this);
        if (!isHytaleFormat() || this.texture !== 0) return;

        for (let element of UVEditor.getMappableElements() as Cube[]) {
            let texture = getFirstFaceTexture(element);
            if (!texture) continue;
            this.texture = texture;
            this.layer = texture.selected_layer || null;
            this.updateTextureCanvas();
            return;
        }
    };
    track({
        delete() {
            vue.updateTexture = originalUpdateTexture;
        }
    });
    // Runs on every UV editor update: stops at the first textured face, selected faces first, each face once
    function getFirstFaceTexture(element: Cube): Texture | undefined {
        let keys = new Set([...UVEditor.getSelectedFaces(element), ...Object.keys(element.faces)]);
        for (let key of keys) {
            let texture = element.faces[key as CubeFaceDirection]?.getTexture();
            if (texture instanceof Texture) return texture;
        }
    }

    /*let on_update_select = Blockbench.on('update_texture_selection', (arg) => {
        if (Texture.getDefault()) updateUVSize(Texture.getDefault());
    })
    track(on_update_select);
    */
}
