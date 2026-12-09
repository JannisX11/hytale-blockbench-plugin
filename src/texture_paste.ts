//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";

// Top-left offset that centres a width×height image on the visible part of the UV editor
function getViewCenterOffset(texture: Texture, width: number, height: number): ArrayVector2 | undefined {
    let viewport: HTMLElement | undefined = UVEditor.vue.$refs.viewport;
    let uv_frame: HTMLElement | undefined = UVEditor.vue.$refs.frame;
    if (!viewport?.clientWidth || !uv_frame) return;
    let view_rect = viewport.getBoundingClientRect();
    let frame_rect = uv_frame.getBoundingClientRect();
    let pixel_size = UVEditor.inner_width / texture.width;
    let center_x = (view_rect.left + viewport.clientLeft + viewport.clientWidth / 2 - frame_rect.left) / pixel_size;
    let center_y = (view_rect.top + viewport.clientTop + viewport.clientHeight / 2 - frame_rect.top) / pixel_size;
    return [
        Math.clamp(Math.round(center_x - width / 2), 0, texture.width - width),
        Math.clamp(Math.round(center_y - height / 2), 0, texture.display_height - height) + (texture.currentFrame || 0) * texture.display_height,
    ];
}

export function setupTexturePaste() {
    // Texture whose pending paste lands at the view centre
    let center_on: Texture | null = null;

    let shared_paste = SharedActions.add('paste', {
        subject: 'image_content_view_center',
        condition: () => Prop.active_panel == 'uv' && Modes.paint && UVEditor.texture && isHytaleFormat(),
        priority: 3,
        run(event) {
            // Ctrl+Shift+V, the paste keybind's shift variation, keeps the copied position
            let in_place = !!event && (BarItems.paste as Action).keybind.additionalModifierTriggered(event, 'multiple');
            center_on = in_place ? null : UVEditor.texture;
            SharedActions.runSpecific('paste', 'image_content_photoshop', event) || SharedActions.runSpecific('paste', 'image_content', event);
        }
    });

    // Moves the pasted layer before the paste's undo step is saved
    let finish_listener = Blockbench.on('finish_edit', ({message}) => {
        if (message != 'Paste into texture' || !center_on) return;
        let texture = center_on;
        center_on = null;
        let layer = texture.selected_layer;
        if (!(layer instanceof TextureLayer) || !layer.in_limbo) return;
        let offset = getViewCenterOffset(texture, layer.width, layer.height);
        if (!offset) return;
        layer.offset[0] = offset[0];
        layer.offset[1] = offset[1];
        texture.updateLayerChanges();
    });
    track(shared_paste, finish_listener);
}
