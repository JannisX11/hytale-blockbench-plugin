//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { setupAnimationCodec } from "./blockyanim";
import { setupAttachments } from "./attachments";
import { setupAnimation } from "./animations";
import { cleanup, track } from "./cleanup";
import { setupElements } from "./element";
import { setupQuadConversion } from "./quad_conversion";
import { setupUVCycling } from "./uv_cycling";
import { setupChecks } from "./validation";
import Package from './../package.json'
import { FORMAT_IDS, setupFormats } from "./formats";
import { setupPhotoshopTools } from "./photoshop_copy_paste";
import { setupTexturePaste } from "./texture_paste";
import { CustomPivotMarker, GroupPivotIndicator } from "./pivot_marker"
import { setupOutlinerFilter } from "./outliner_filter";
import { setupTextureHandling, updateUVSize } from "./texture";
import { setupNameOverlap } from "./name_overlap";
import { setupUVOutline } from "./uv_outline";
import { setupPreviewScenes } from "./preview_scenes";
import { setupUVCanvasResize } from "./uv_canvas_resize";
import { setupAltDuplicate } from "./alt_duplicate";
import { setupPivotControl } from "./pivot_control";
import { setupMirrorFix } from "./mirror_fix";
import { setupChangeOrientation } from "./change_orientation";
import { setupGroupRotation } from "./group_rotation";
import { setupRotationGizmo } from "./rotation_gizmo";
import { setupPivotGizmo } from "./pivot_gizmo";
import { setupShortcuts } from "./shortcuts";
import { setupPivotSnap } from "./pivot_snap";
import { setupNondestructiveUVMove } from "./nondestructive_uv_move";
import { setupUVSelect } from "./uv_select";
import { setupUVFill } from "./uv_fill";
import { setupEraserLockAlpha } from "./eraser_lock_alpha";
import { setupUITweaks } from "./ui_tweaks";
import { setupFirstPerson } from "./first_person";
import { setupBrushConstrain } from "./brush_constrain";
import { setupMirrorModeling } from "./mirror_modeling";
import { setupUVLinkVariants } from "./uv_link_variants";
import { setupUVDragView } from "./uv_drag_view";
import { setupModelInfo } from "./model_info";
import { setupInGameRendering } from "./ingame_rendering";
import { setupElementMask } from "./element_mask";

BBPlugin.register('hytale_plugin', {
    title: 'Hytale Models',
    author: 'JannisX11, Kanno',
    icon: 'icon.png',
    version: Package.version,
    description: 'Create models and animations for Hytale',
    tags: ['Hytale'],
    variant: 'both',
    min_version: '5.2.0',
    await_loading: true,
    has_changelog: true,
	creation_date: "2025-12-22",
    contributes: {
        formats: FORMAT_IDS,
        open_extensions: ['blockymodel']
    },
    repository: 'https://github.com/JannisX11/hytale-blockbench-plugin',
    bug_tracker: 'https://github.com/JannisX11/hytale-blockbench-plugin/issues',
    contributors: ['Hedaox', 'MelodicAlbuild'],
    onload() {

        setupFormats();
        setupElements();
        setupQuadConversion();
        setupPivotControl();
        setupGroupRotation();
        setupRotationGizmo();
        setupPivotGizmo();
        setupAnimation();
        setupAnimationCodec();
        setupAttachments();
        setupFirstPerson();
        setupOutlinerFilter();
        setupChecks();
        setupModelInfo();
        setupPhotoshopTools();
        setupTexturePaste();
        setupUVCycling();
        setupUVSelect();
        setupTextureHandling();
        setupAltDuplicate();
        setupNameOverlap();
        setupUVOutline();
        setupMirrorFix();
        setupChangeOrientation();
        setupPreviewScenes();
        setupUVCanvasResize();
        setupShortcuts();
        setupUITweaks();
        setupPivotSnap();
        setupNondestructiveUVMove();
        setupUVFill();
        setupEraserLockAlpha();
        setupBrushConstrain();
        setupMirrorModeling();
        setupUVLinkVariants();
        setupUVDragView();
        setupInGameRendering();
        setupElementMask();

        // Collections panel setting
        let panel_setup_listener: Deletable;
        function showCollectionPanel(): boolean {
            const local_storage_key = 'hytale_plugin:collection_panel_setup';
            if (localStorage.getItem(local_storage_key)) return true;
            if (!Modes.edit) return false;

            if (Panels.collections.slot == 'hidden') {
                Panels.collections.moveTo('right_bar');
            }
            if (Panels.collections.folded) {
                Panels.collections.fold();
            }
            if (panel_setup_listener) {
                panel_setup_listener.delete();
                panel_setup_listener = undefined;
            }
            localStorage.setItem(local_storage_key, "true");
            return true;
        }
        if (!showCollectionPanel()) {
            panel_setup_listener = Blockbench.on('select_mode', showCollectionPanel);
        }

        let on_finish_edit = Blockbench.on('generate_texture_template', (arg: {texture: Texture, elements: OutlinerElement[]}) => {
            for (let element of arg.elements) {
                if (element instanceof Cube == false) continue;
                element.autouv = 1;
            }
        })
        track(on_finish_edit);

        let pivot_marker = new CustomPivotMarker();
        track(pivot_marker)

        let group_pivot_indicator = new GroupPivotIndicator();
        track(group_pivot_indicator)
        
    },
    onunload() {
        cleanup();
    }
})
