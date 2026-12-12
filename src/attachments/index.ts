//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { CustomMenuItem } from "blockbench-types/generated/interface/menu";
import { track } from "../cleanup";
import { isHytaleFormat } from "../formats";
import { setupAttachmentTextures } from "./texture";
import { setupDelete } from "./delete";
import { setupImport } from "./import";
import { setupCreateAttachment } from "./create";
import { setupAddToAttachment } from "./add_to";
import { setupAttachmentValidation } from "./validation";
import { setupAttachmentWatcher } from "./watcher";
import { setupDetachFromAttachment } from "./detach";
import { setupCollectionColor } from "./collection_color";
import { setupCollectionFolders } from "./collection_folder";
import { setupUnload } from "./unload";
import { setupAttachTo } from "./attach_to";
import { setupAttachmentRename } from "./rename";
import { setupHeld } from "./held";

export { AttachmentCollection } from "./texture";
export { reload_all_attachments, reloadAttachment } from "./import";

function setupCollectionDoubleClick() {
	let collectionsNode = Panels.collections?.node;
	if (!collectionsNode) return;

	function onDblClick(e: MouseEvent) {
		if (!isHytaleFormat()) return;
		if ((e.target as HTMLElement).closest('.in_list_button')) return;

		let target = e.target as HTMLElement;
		while (target && !target.classList?.contains('collection')) {
			target = target.parentElement as HTMLElement;
		}
		if (!target) return;

		let uuid = target.getAttribute('uuid');
		let collection = Collection.all.find(c => c.uuid === uuid);
		if (!collection?.export_path) return;

		let structure = Collection.menu.structure;
		if (!Array.isArray(structure)) return;
		let openEntry = structure.find((entry): entry is CustomMenuItem => typeof entry == 'object' && 'id' in entry && entry.id === 'open');
		if (openEntry && Condition(openEntry.condition, collection)) {
			e.stopPropagation();
			openEntry.click(collection);
		}
	}

	collectionsNode.addEventListener('dblclick', onDblClick, true);
	track({
		delete() {
			collectionsNode.removeEventListener('dblclick', onDblClick, true);
		}
	});
}

function setupOutlinerStyles() {
	let style = Blockbench.addCSS(`
		.outliner_object.hytale_attachment_piece > .icon.material-icons:not(.outliner_toggle)::before {
			content: "attachment";
			display: block;
			margin-bottom: 10px;
			margin-right: 10px;
		}
		.outliner_object.hytale_quad > .icon.fa_big.fa-cube::before {
			content: "\\f0c8";
			font-weight: 400;
			font-style: italic;
		}
		.outliner_object.hytale_attachment_piece > input[type=text] {
			text-decoration: underline;
		}
	`);
	let outlinerHook = Blockbench.on('get_outliner_node_classes', ({node, classes}: any) => {
		if (isHytaleFormat()) {
			if (node.is_piece) classes.push('hytale_attachment_piece');
			if (node instanceof Cube && node.size().some(v => Math.epsilon(v, 0))) {
				classes.push('hytale_quad');
			}
		}
	});
	// Cube sizes aren't reactive, so redraw cube rows after edits to update the quad icon
	function refreshCubeRows() {
		if (!isHytaleFormat()) return;
		function visit(component: Vue) {
			if (component.$props?.node instanceof Cube) component.$forceUpdate();
			component.$children.forEach(visit);
		}
		visit(Panels.outliner.inside_vue);
	}
	let refresh_listeners = (['finished_edit', 'undo', 'redo'] as const).map(event => Blockbench.on(event, refreshCubeRows));
	track(outlinerHook, style, ...refresh_listeners);
}

export function setupAttachments() {
	setupAttachmentTextures();
	setupDelete();
	setupImport();
	setupCreateAttachment();
	setupAddToAttachment();
	setupDetachFromAttachment();
	setupAttachmentValidation();
	setupAttachmentWatcher();
	setupCollectionDoubleClick();
	setupUnload();
	setupCollectionFolders();
	setupCollectionColor();
	setupAttachTo();
	setupAttachmentRename();
	setupHeld();
	setupOutlinerStyles();
}
