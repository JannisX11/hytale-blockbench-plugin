//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { CustomMenuItem } from "blockbench-types/generated/interface/menu";
import { track } from "../cleanup";
import { FORMAT_IDS, isHytaleFormat } from "../formats";
import { updateUVSize } from "../texture";
import { findCollectionOf, withOwnershipScope } from "./attach_to";

export type AttachmentCollection = Collection & {
	texture: string;
}

export function cloneTexture(tex: Texture): Texture {
	let copy = tex.getSaveCopy();
	delete copy.path;
	delete copy.uuid;
	let cloned = new Texture(copy);
	cloned.convertToInternal(tex.getDataURL());
	cloned.load();
	let sourcePath = tex.path || (tex as any).source_path;
	if (sourcePath) (cloned as any).source_path = sourcePath;
	return cloned;
}

export function resolveTexturePath(tex: Texture): string {
	if (tex.path) return tex.path;
	if ((tex as any).source_path) return (tex as any).source_path;
	let source = Texture.all.find(s => s.name === tex.name && s.path && s.uuid !== tex.uuid);
	return source?.path || '';
}

function isAttachmentTextureGroup(groupUuid: string): boolean {
	let tg = TextureGroup.all.find(tg => tg.uuid === groupUuid);
	if (!tg) return false;
	return Collection.all.some(c => c.name === tg.name && c.export_codec === 'blockymodel');
}

// Clone textures that already belong to another group so each attachment gets its own copy
export function processAttachmentTextures(attachmentName: string, newTextures: Texture[], fileName: string = attachmentName): string {
	let textureGroup = new TextureGroup({ name: attachmentName });
	textureGroup.folded = true;
	textureGroup.add();

	if (newTextures.length === 0) return '';

	for (let i = 0; i < newTextures.length; i++) {
		let tex = newTextures[i];
		if (tex.group && tex.group !== textureGroup.uuid) {
			let cloned = cloneTexture(tex);
			cloned.add(false);
			tex = cloned;
			newTextures[i] = cloned;
		}
		tex.group = textureGroup.uuid;
		updateUVSize(tex);
	}

	let texture = newTextures.find(t => t.name.startsWith(fileName)) ?? newTextures[0];
	return texture.uuid;
}


export function setupAttachmentTextures() {
	let textureProperty = new Property(Collection, 'string', 'texture', {
		condition: { formats: FORMAT_IDS }
	});
	track(textureProperty);

	// Textures by uuid for the UV editor render running, dropped when it returns
	let textureMemo: Map<string, Texture | null> | undefined;
	let scoped = <T>(fn: () => T): T => {
		if (textureMemo) return fn();
		textureMemo = new Map();
		try {
			return withOwnershipScope(fn);
		} finally {
			textureMemo = undefined;
		}
	};

	// Resolve texture per-collection instead of per-face
	let originalGetTexture = CubeFace.prototype.getTexture;
	CubeFace.prototype.getTexture = function(...args) {
		if (isHytaleFormat()) {
			let collection = findCollectionOf(this.cube) as AttachmentCollection | undefined;
			if (collection && "texture" in collection) {
				if (!collection.texture) return null;
				let texture = textureMemo?.get(collection.texture);
				if (texture === undefined) {
					texture = Texture.all.find(t => t.uuid == collection.texture) ?? null;
					textureMemo?.set(collection.texture, texture);
				}
				return texture;
			}
			if (this.texture == null) return null;
			return Texture.getDefault();
		}
		return originalGetTexture.call(this, ...args);
	};
	track({
		delete() {
			CubeFace.prototype.getTexture = originalGetTexture;
		}
	});

	// The UV editor looks up every face's texture on each render; read ownership once per render. No event covers it
	let uvVue = UVEditor.vue;
	let originalRender = uvVue._render;
	uvVue._render = function(this: Vue) {
		return scoped(() => originalRender.call(this));
	};
	// Box selection tests every face's texture per pointer move, in handlers onPointerDown registers; run them scoped too. No event covers them
	type Handler = (event: Event) => void;
	let scopedHandlers = new WeakMap<Handler, Handler>();
	let scopeHandler = (handler: Handler): Handler => {
		let wrapped = scopedHandlers.get(handler);
		if (!wrapped) {
			wrapped = event => {
				// The handlers remove themselves by their own reference
				let remove = window.removeEventListeners;
				window.removeEventListeners = (el, events, func, option) => remove(el, events, scopedHandlers.get(func) ?? func, option);
				try {
					scoped(() => handler(event));
				} finally {
					window.removeEventListeners = remove;
				}
			};
			scopedHandlers.set(handler, wrapped);
		}
		return wrapped;
	};
	let originalPointerDown = uvVue.onPointerDown;
	uvVue.onPointerDown = function(this: Vue, event: PointerEvent) {
		if (!isHytaleFormat()) return originalPointerDown.call(this, event);
		let add = window.addEventListeners;
		window.addEventListeners = (el, events, func, option) => add(el, events, scopeHandler(func), option);
		try {
			return originalPointerDown.call(this, event);
		} finally {
			window.addEventListeners = add;
		}
	};
	track({
		delete() {
			uvVue._render = originalRender;
			uvVue.onPointerDown = originalPointerDown;
		}
	});

	// BB deduplicates textures by path in fromPath() (removes duplicate) and add()
	// (returns existing). Both break sharing the same texture across attachment groups.
	let isDedupRemove = false;

	let originalFromPath = Texture.prototype.fromPath;
	Texture.prototype.fromPath = function(this: Texture, ...args: any[]) {
		if (isHytaleFormat()) {
			isDedupRemove = true;
			try {
				return originalFromPath.apply(this, args);
			} finally {
				isDedupRemove = false;
			}
		}
		return originalFromPath.apply(this, args);
	};
	track({
		delete() {
			Texture.prototype.fromPath = originalFromPath;
		}
	});

	let originalRemove = Texture.prototype.remove;
	Texture.prototype.remove = function(this: Texture, ...args: any[]) {
		if (isDedupRemove && this.group && isAttachmentTextureGroup(this.group)) {
			return;
		}
		return originalRemove.apply(this, args);
	};
	track({
		delete() {
			Texture.prototype.remove = originalRemove;
		}
	});

	let originalAdd = Texture.prototype.add;
	Texture.prototype.add = function(this: Texture, ...args: any[]) {
		if (isHytaleFormat() && this.path) {
			let savedPath = this.path;
			this.path = '';
			let result = originalAdd.apply(this, args);
			this.path = savedPath;
			return result;
		}
		return originalAdd.apply(this, args);
	};
	track({
		delete() {
			Texture.prototype.add = originalAdd;
		}
	});

	// "Set Texture" submenu on collection right-click
	let assignTexture: CustomMenuItem = {
		id: 'set_texture',
		name: 'menu.cube.texture',
		icon: 'collections',
		condition: { formats: FORMAT_IDS },
		children(context: AttachmentCollection) {
			function applyTexture(textureValue: string, undoMessage: string) {
				Undo.initEdit({ collections: Collection.selected });
				for (let collection of Collection.selected) {
					// @ts-expect-error
					collection.texture = textureValue;
				}
				Undo.finishEdit(undoMessage);
				Canvas.updateAllFaces();
			}

			let arr: CustomMenuItem[] = [
				{
					icon: 'crop_square',
					name: Format.single_texture_default ? 'menu.cube.texture.default' : 'menu.cube.texture.blank',
					click() {
						applyTexture('', 'Unassign texture from collection');
					}
				}
			];

			Texture.all.forEach(t => {
				arr.push({
					name: t.name,
					icon: t.img,
					marked: t.uuid == context.texture,
					click() {
						applyTexture(t.uuid, 'Apply texture to collection');
					}
				});
			});

			return arr;
		}
	};
	Collection.menu.addAction(assignTexture);
	track({
		delete() {
			Collection.menu.removeAction('set_texture');
		}
	});

	// Ctrl+drag: clone texture into target group, keep original in source group
	let cloneKeybind = new KeybindItem('hytale_clone_texture_modifier', {
		name: 'Duplicate Texture on Drop',
		description: 'Hold this key while dropping a texture to duplicate it instead of moving',
		keybind: new Keybind({ key: 18 }),
		category: 'textures'
	});
	track(cloneKeybind);

	let cloneModifierHeld = false;
	function onCloneKeyDown(e: KeyboardEvent) {
		let kb = cloneKeybind.keybind;
		if (e.keyCode === kb.key || (e.key === 'Alt' && (kb.key === 18 || kb.alt))) {
			cloneModifierHeld = true;
		}
	}
	function onCloneKeyUp(e: KeyboardEvent) {
		let kb = cloneKeybind.keybind;
		if (e.keyCode === kb.key || (e.key === 'Alt' && (kb.key === 18 || kb.alt))) {
			cloneModifierHeld = false;
		}
	}
	document.addEventListener('keydown', onCloneKeyDown, true);
	document.addEventListener('keyup', onCloneKeyUp, true);
	track({ delete() {
		document.removeEventListener('keydown', onCloneKeyDown, true);
		document.removeEventListener('keyup', onCloneKeyUp, true);
	}});

	let pendingCloneFixups: Texture[] = [];

	let finishEditListener = Blockbench.on('finish_edit', (event: any) => {
		try {
			if (!isHytaleFormat() || !cloneModifierHeld) return;
			let aspects = event.aspects;
			let beforeSave = Undo.current_save;
			if (!beforeSave?.textures || !aspects?.textures) return;

			let clones: Texture[] = [];
			for (let tex of aspects.textures) {
				let saved = beforeSave.textures[tex.uuid];
				if (!saved) continue;

				let oldGroup = saved.group;
				if (!oldGroup || oldGroup === tex.group) continue;
				if (!isAttachmentTextureGroup(oldGroup)) continue;

				// Restore original to its attachment group, clone goes to target
				let targetGroup = tex.group;
				tex.group = oldGroup;

				let cloned = cloneTexture(tex);
				cloned.group = targetGroup;
				cloned.add(false);
				clones.push(cloned);

				pendingCloneFixups.push(cloned);
			}
			if (clones.length) {
				aspects.textures.push(...clones);
				Canvas.updateLayeredTextures();
			}
		} catch (e) {
			console.error('[Hytale] texture clone error:', e);
		}
	});
	track(finishEditListener);

	let finishedEditListener = Blockbench.on('finished_edit', (event: any) => {
		if (!isHytaleFormat()) return;

		// Drag-clones are internal, mark saved to hide save icon
		for (let clone of pendingCloneFixups) {
			if (Texture.all.includes(clone)) {
				clone.saved = true;
			}
		}
		pendingCloneFixups.length = 0;

		// Auto-assign imported texture to collection if it has none
		let aspects = event.aspects;
		if (!aspects?.textures) return;
		for (let tex of aspects.textures) {
			if (!tex.group || !isAttachmentTextureGroup(tex.group)) continue;
			let tg = TextureGroup.all.find(tg => tg.uuid === tex.group);
			if (!tg) continue;
			let collection = Collection.all.find(c => c.name === tg.name && c.export_codec === 'blockymodel') as AttachmentCollection | undefined;
			if (!collection || collection.texture) continue;
			collection.texture = tex.uuid;
			Canvas.updateAllFaces();
		}
	});
	track(finishedEditListener);
}
