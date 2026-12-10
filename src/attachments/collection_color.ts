//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { CustomMenuItem } from "blockbench-types/generated/interface/menu";
import { track } from "../cleanup";
import { FORMAT_IDS, isHytaleFormat } from "../formats";
import { isHeld } from "./held";
import { getAttachmentOwners } from "./attach_to";

// Collection color index, added by the plugin's color property
type ColoredCollection = Collection & { color?: number };

const SCOPE_CLASS = 'hytale_scope_override';
const COLOR_CLASS = 'hytale_collection_colored';
const COLOR_VAR = '--hytale-collection-color';
const BORDER_VAR = '--hytale-collection-border';
let colorUpdatePending = false;
let minimalColoring = false;

function scheduleColorUpdate() {
	if (colorUpdatePending) return;
	colorUpdatePending = true;
	requestAnimationFrame(() => {
		colorUpdatePending = false;
		applyCollectionColors();
	});
}

function hexToRgba(hex: string, alpha: number): string {
	let r = parseInt(hex.slice(1, 3), 16);
	let g = parseInt(hex.slice(3, 5), 16);
	let b = parseInt(hex.slice(5, 7), 16);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getMarker(collection: Collection) {
	let colorIndex = (collection as ColoredCollection).color;
	return colorIndex != null && colorIndex >= 0 ? markerColors[colorIndex % markerColors.length] : null;
}

// Writes only what differs: it runs after every edit and selection, and unchanged rows then cost no style recalculation
function setStyle(el: HTMLElement, property: string, value: string) {
	if (el.style.getPropertyValue(property) === value) return;
	if (value) el.style.setProperty(property, value);
	else el.style.removeProperty(property);
}

export function applyCollectionColors() {
	if (!isHytaleFormat()) return;

	// Outliner: scope override on every attachment node, tinted by the attachment's color
	const outlinerPanel = Panels.outliner?.node;
	if (outlinerPanel) {
		let owners = getAttachmentOwners();
		for (let li of outlinerPanel.querySelectorAll('li.outliner_node')) {
			let obj = li.querySelector(':scope > .outliner_object') as HTMLElement | null;
			if (!obj) continue;
			let node = OutlinerNode.uuids[li.id];
			let owner = node && owners.get(node);
			let marker = owner && getMarker(owner);
			obj.classList.toggle(SCOPE_CLASS, !!owner);
			obj.classList.toggle(COLOR_CLASS, !!marker);
			setStyle(obj, COLOR_VAR, marker && !minimalColoring ? hexToRgba(marker.pastel, 0.12) : '');
			setStyle(obj, BORDER_VAR, marker ? marker.standard : '');
		}
	}

	// Collections panel: scope override, attachment type icon, tinted by the color
	const collectionsPanel = Panels.collections?.node;
	if (collectionsPanel) {
		for (let li of collectionsPanel.querySelectorAll('li.collection') as NodeListOf<HTMLElement>) {
			let collection = Collection.all.find(c => c.uuid === li.getAttribute('uuid'));
			let attachment = collection?.export_codec === 'blockymodel' ? collection : undefined;
			let marker = attachment && getMarker(attachment);
			li.classList.toggle(SCOPE_CLASS, !!attachment);
			li.classList.toggle(COLOR_CLASS, !!marker);
			setStyle(li, BORDER_VAR, marker ? marker.standard : '');

			let icon = li.querySelector(':scope > i.material-icons') as HTMLElement | null;
			if (!icon) continue;
			let type = attachment && (isHeld(attachment) ? 'pan_tool' : 'checkroom');
			// Only on change, the collections observer would loop otherwise
			if (type && icon.textContent !== type) icon.textContent = type;
			icon.classList.toggle('hytale_collection_icon_colored', !!marker);
			setStyle(icon, 'color', marker ? marker.standard : '');
		}
	}
}

export function setupCollectionColor() {
	let colorProperty = new Property(Collection, 'number', 'color', {
		default: -1,
		condition: { formats: FORMAT_IDS }
	});
	track(colorProperty);

	let colorMenuItem: CustomMenuItem = {
		id: 'set_collection_color',
		name: 'menu.cube.color',
		icon: 'color_lens',
		condition: { formats: FORMAT_IDS },
		children() {
			let items: CustomMenuItem[] = [
				{
					icon: 'block',
					name: 'generic.none',
					click() {
						Undo.initEdit({ collections: Collection.selected });
						for (let collection of Collection.selected) {
							// @ts-expect-error
							collection.color = -1;
						}
						Undo.finishEdit('Remove collection color');
						applyCollectionColors();
					}
				}
			];
			for (let i = 0; i < markerColors.length; i++) {
				let color = markerColors[i];
				items.push({
					icon: 'bubble_chart',
					color: color.standard,
					name: color.name || 'cube.color.' + color.id,
					click() {
						Undo.initEdit({ collections: Collection.selected });
						for (let collection of Collection.selected) {
							// @ts-expect-error
							collection.color = i;
						}
						Undo.finishEdit('Set collection color');
						applyCollectionColors();
					}
				});
			}
			return items;
		}
	};
	Collection.menu.addAction(colorMenuItem, '#settings');
	track({
		delete() {
			Collection.menu.removeAction('set_collection_color');
		}
	});

	let setting = new Setting('minimal_attachment_coloring', {
		name: 'Subtle Attachment Colors',
		category: 'edit',
		description: 'Colored attachments will only show a thin line indicator in the outliner instead of a full row highlight.',
		type: 'toggle',
		value: false,
		onChange(value: boolean) {
			minimalColoring = value;
			applyCollectionColors();
		}
	});
	minimalColoring = setting.value as boolean;
	track(setting);

	let style = Blockbench.addCSS(`
		.${SCOPE_CLASS} {
			--color-scope: transparent !important;
		}
		.outliner_object.${COLOR_CLASS}:not(.selected) {
			background-color: var(${COLOR_VAR});
		}
		.${COLOR_CLASS} {
			border-left-color: var(${BORDER_VAR}) !important;
		}
	`);

	let hookFinishedEdit = Blockbench.on('finished_edit', scheduleColorUpdate);
	let hookSelectMode = Blockbench.on('select_mode', scheduleColorUpdate);
	let hookSelection = Blockbench.on('update_selection', scheduleColorUpdate);

	let outlinerList = Panels.outliner?.node?.querySelector('#cubes_list');
	let outlinerObserver: MutationObserver | null = null;
	if (outlinerList) {
		outlinerObserver = new MutationObserver(scheduleColorUpdate);
		outlinerObserver.observe(outlinerList, { childList: true, subtree: true });
	}
	// Re-renders reset the attachment type icon
	let collectionsList = Panels.collections?.node?.querySelector('#collections_list');
	let collectionsObserver: MutationObserver | null = null;
	if (collectionsList) {
		collectionsObserver = new MutationObserver(scheduleColorUpdate);
		collectionsObserver.observe(collectionsList, { childList: true, subtree: true, characterData: true });
	}

	setTimeout(applyCollectionColors, 100);

	track(hookFinishedEdit, hookSelectMode, hookSelection, style, {
		delete() {
			outlinerObserver?.disconnect();
			collectionsObserver?.disconnect();
			Panels.outliner?.node?.querySelectorAll(`.${SCOPE_CLASS}`).forEach(el => {
				(el as HTMLElement).style.removeProperty(COLOR_VAR);
				(el as HTMLElement).style.removeProperty(BORDER_VAR);
				el.classList.remove(SCOPE_CLASS, COLOR_CLASS);
			});
			Panels.collections?.node?.querySelectorAll(`.${SCOPE_CLASS}`).forEach(el => {
				(el as HTMLElement).style.removeProperty(BORDER_VAR);
				el.classList.remove(SCOPE_CLASS, COLOR_CLASS);
			});
			Panels.collections?.node?.querySelectorAll('.hytale_collection_icon_colored').forEach(el => {
				(el as HTMLElement).style.removeProperty('color');
				el.classList.remove('hytale_collection_icon_colored');
			});
			// Blockbench's own collection icon
			Panels.collections?.node?.querySelectorAll('li.collection > i.material-icons').forEach(el => {
				el.textContent = 'inventory_2';
			});
		}
	});
}
