//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { parseAnimationFile } from "./blockyanim"
import { track } from "./cleanup"
import { Config } from "./config"
import { FORMAT_IDS } from "./formats"
import { cubeIsQuad, getBoneAnchor, getMainShape, isGamePiece, isPieceNode, qualifiesAsMainShape } from "./util"
import { markSelfWrite } from "./attachments/watcher"
import { isUnloaded } from "./attachments/unload"
import { getAttachChain, getAttachmentOwners, getOwningAttachment } from "./attachments/attach_to"
import { isHeld } from "./attachments/held"
import { BlockymodelAttachment, BlockymodelFolder, compileAttachmentList, loadAttachmentList } from "./attachments/attachment_list"

export type BlockymodelJSON = {
	nodes: BlockymodelNode[]
	format?: string
	lod?: 'auto'
	attachments?: BlockymodelAttachment[]
	attachmentFolders?: BlockymodelFolder[]
}
type QuadNormal = '+X' | '+Y' | '+Z' | '-X' | '-Y' | '-Z';
export type BlockymodelNode = {
	id: string
	name: string
	/** In-memory snapshots only: keeps outliner uuids and view state across rebuilds */
	uuid?: string
	shapeUuid?: string
	/** File visibility of the node's shape, or of the group if it has none */
	fileHidden?: boolean
	/** A group shares shape.visible with its main shape, so its own eye state is kept separately */
	groupVisible?: boolean
	position: IVector
	orientation: IQuaternion
	shape?: {
		offset: IVector
		stretch: IVector
		textureLayout: Record<string, IUvFace>
		type: 'box' | 'none' | 'quad'
		settings: {
			/**
			 * Dimensions of the cube
			 */
			size?: IVector
			/**
			 * For quads, the normal direction of the plane
			 */
			normal?: QuadNormal
			/**
			 * unknown
			 */
			isPiece?: boolean
			/**
			 * Indicates that the node should be convertex into a basic cube rather than a group containing a group
			 */
			isStaticBox?: true
		}
		unwrapMode: "custom"
		visible: boolean
		doubleSided: boolean
		shadingMode: 'flat' | 'standard' | 'fullbright' | 'reflective'
	}
	children?: BlockymodelNode[]
}
type IUvRot = 0 | 90 | 180 | 270;
type IUvFace = {
	offset: {x: number, y: number}
	mirror: {x: boolean, y: boolean}
	angle: IUvRot
	transparent?: boolean
	lockUVs?: boolean
}
type IVector = {x: number, y: number, z: number}
type IQuaternion = {x: number, y: number, z: number, w: number}

export type CubeHytale = Cube & {
	shading_mode: 'flat' |'standard' |'fullbright' |'reflective'
	double_sided: boolean
}

type GroupHytale = Group & {
	is_piece: boolean
}
// A piece bound to a bone keeps its place in the file, since the game discards its transform
type AttachedPiece = Group & {
	file_parent: string
	original_position: ArrayVector3
	original_rotation: ArrayVector3
}
// Attachment visibility toggles are view-only, the file keeps its own state
type HiddenInFile = OutlinerNode & {
	file_hidden?: boolean
}

interface CompileOptions {
	attachment?: Collection,
	raw?: boolean
	uuids?: boolean
}

/**
 * Discovers texture paths for a model by checking:
 * 1. Same directory - files matching model name or Texture.png
 * 2. {ModelName}_Textures subfolder
 */
export function discoverTexturePaths(dirname: string, modelName: string): string[] {
	let fs = requireNativeModule('fs');
	let paths: string[] = [];

	// 1. Same directory - files matching model name or Texture.png
	let dirFiles = fs.readdirSync(dirname);
	for (let fileName of dirFiles) {
		if (fileName.match(/\.png$/i) && (fileName.startsWith(modelName) || fileName == 'Texture.png')) {
			paths.push(PathModule.join(dirname, fileName));
		}
	}

	// 2. Check for {ModelName}_Textures folder
	let texturesFolderPath = PathModule.join(dirname, `${modelName}_Textures`);
	if (fs.existsSync(texturesFolderPath) && fs.statSync(texturesFolderPath).isDirectory()) {
		let folderFiles = fs.readdirSync(texturesFolderPath);
		for (let fileName of folderFiles) {
			if (fileName.match(/\.png$/i)) {
				paths.push(PathModule.join(texturesFolderPath, fileName));
			}
		}
	}

	// Remove duplicates
	return [...new Set(paths)];
}

/**
 * Loads textures from an array of file paths.
 * Optionally prefers a texture matching preferredName as primary.
 */
function loadTexturesFromPaths(paths: string[], preferredName?: string): Texture[] {
	const textures: Texture[] = [];
	for (let texturePath of paths) {
		let texture = Texture.all.find(t => t.path == texturePath);
		if (!texture) {
			texture = new Texture().fromPath(texturePath).add(false, true);
		}
		textures.push(texture);
	}
	if (textures.length > 0) {
		let primary = (preferredName && textures.find(t => t.name.startsWith(preferredName))) || textures[0];
		if (!Texture.all.find(t => t.use_as_default)) {
			primary.use_as_default = true;
		}
	}
	return textures;
}

/**
 * Prompts the user to import textures when none are found automatically.
 * Offers options to select individual files or a folder containing textures.
 */
function promptForTextures(dirname: string) {
	Blockbench.showMessageBox({
		title: 'Import Textures',
		message: 'No textures were found for this model. How would you like to import textures?',
		buttons: ['Select Files', 'Select Folder', 'Skip'],
	}, (choice) => {
		let project = Project;
		if (choice === 2 || !project) return;

		if (choice === 0) {
			// Select individual texture files
			Blockbench.import({
				resource_id: 'texture',
				extensions: ['png'],
				type: 'PNG Textures',
				multiple: true,
				readtype: 'image',
				startpath: dirname
			}, (files) => {
				if (Project !== project || files.length === 0) return;
				let paths = files.map(f => f.path).filter((p): p is string => !!p);
				loadTexturesFromPaths(paths);
			});
		} else if (choice === 1) {
			// Select folder containing textures
			let folderPath = Blockbench.pickDirectory({
				title: 'Select Texture Folder',
				startpath: dirname,
				resource_id: 'texture'
			});
			if (folderPath && Project === project) {
				let fs = requireNativeModule('fs');
				let files = fs.readdirSync(folderPath);
				let pngFiles = files.filter((f: string) => f.match(/\.png$/i));

				if (pngFiles.length === 0) {
					Blockbench.showQuickMessage('No PNG files found in selected folder');
					return;
				}

				let paths = pngFiles.map((f: string) => PathModule.join(folderPath, f));
				loadTexturesFromPaths(paths);
			}
		}
	});
}

export function setupBlockymodelCodec(): Codec {
	let codec = new Codec('blockymodel', {
		name: 'Hytale Blockymodel',
		extension: 'blockymodel',
		remember: true,
		support_partial_export: true,
		load_filter: {
			type: 'json',
			extensions: ['blockymodel']
		},
		
		load(model, file, args = {}) {
			let path_segments = file.path && file.path.split(/[\\\/]/);

			// Detect format
			let format = this.format;
			if (model.format) {
				if (model.format == 'prop') {
					format = Formats.hytale_prop;
				}
			} else {
				if (path_segments && path_segments.includes('Blocks')) {
					format = Formats.hytale_prop;
				}
			}

			if (!args.import_to_current_project) {
				setupProject(format)
			}
			if (path_segments && isApp && this.remember && !file.no_file ) {
				path_segments[path_segments.length-1] = path_segments.last().split('.')[0];
				Project.name = path_segments.findLast((p: string) => p != 'Model' && p != 'Models' && p != 'Attachments') ?? 'Model';
				Project.export_path = file.path;
			}

			this.parse(model, file.path, args);

			if (file.path && isApp && this.remember && !file.no_file ) {
				// loadDataFromModelMemory();
				addRecentProject({
					name: Project.name,
					path: Project.export_path,
					icon: Format.icon
				})
				let project = Project;
				setTimeout(() => {
					if (Project == project) updateRecentProjectThumbnail();
				}, 500)
			}
			Settings.updateSettingsInProfiles();
		},
		// MARK: Compile
		compile(options: CompileOptions = {}): string | BlockymodelJSON {
			let model: BlockymodelJSON = {
				nodes: [],
				format: Format.id == 'hytale_prop' ? 'prop' : 'character',
				lod: 'auto'
			}
			let node_id = 1;
			// Compiling doesn't change the outliner, so ownership is resolved once
			const owners = getAttachmentOwners();

			let formatVector = (input: ArrayVector3) => {
				return new oneLiner({
					x: input[0],
					y: input[1],
					z: input[2],
				}) as IVector;
			};
			/*
			Process group
				if no cube, set to shape:none
				if child cube
			*/
			// Attachment eye toggles are view-only, so attachment files keep their own state
			let fileVisible = (node: OutlinerNode) => options.uuids || !options.attachment ? !!node.visibility : !(node as HiddenInFile).file_hidden;

			function turnNodeIntoBox(node: BlockymodelNode, cube: CubeHytale, original_element: CubeHytale | Group) {
				let size = cube.size();
				let stretch = cube.stretch.slice() as ArrayVector3;
				let offset: ArrayVector3 = [
					Math.lerp(cube.from[0], cube.to[0], 0.5) - original_element.origin[0],
					Math.lerp(cube.from[1], cube.to[1], 0.5) - original_element.origin[1],
					Math.lerp(cube.from[2], cube.to[2], 0.5) - original_element.origin[2],
				];
				node.shape.type = 'box';
				node.shape.settings.size = formatVector(size);
				node.shape.offset = formatVector(offset);

				
				if (cubeIsQuad(cube)) {
					node.shape.type = 'quad';
					let used_face = Object.keys(cube.faces).find(fkey => cube.faces[fkey].texture != null);
					let normal: QuadNormal = '+Z';
					switch (used_face) {
						case 'west': normal = '-X'; break;
						case 'east': normal = '+X'; break;
						case 'down': normal = '-Y'; break;
						case 'up': normal = '+Y'; break;
						case 'north': normal = '-Z'; break;
						case 'south': normal = '+Z'; break;
					}
					node.shape.settings.normal = normal;
					delete node.shape.settings.size.z;
					if (normal.endsWith('X')) {
						node.shape.settings.size.x = size[2];
					} else if (normal.endsWith('Y')) {
						node.shape.settings.size.y = size[2];
					}
				}
				node.shape.stretch = formatVector(stretch);

				node.shape.visible = fileVisible(cube);
				node.shape.doubleSided = cube.double_sided == true;
				node.shape.shadingMode = cube.shading_mode;
				node.shape.unwrapMode = 'custom';

				if (cube == original_element) {
					node.shape.settings.isStaticBox = true;
				} else if (options.uuids) {
					node.shapeUuid = cube.uuid;
					node.fileHidden = (cube as HiddenInFile).file_hidden;
				}

				// UV
				const BBToHytaleDirection = {
					north: "back",
					south: "front",
					west: "left",
					east: "right",
					up: "top",
					down: "bottom",
				}
				for (let fkey in cube.faces) {
					let face = cube.faces[fkey];
					if (face.texture == null) continue;
					let direction = BBToHytaleDirection[fkey];
					if (node.shape.type == 'quad') direction = 'front';


					let flip_x = false;
					let flip_y = false;
					let uv_x = Math.min(face.uv[0], face.uv[2]);
					let uv_y = Math.min(face.uv[1], face.uv[3]);
					enum UVAxis {X, Y}
					function flipMinMax(axis: UVAxis) {
						if (axis == UVAxis.X) {
							flip_x = !flip_x;
							if (flip_x) {
								uv_x = Math.max(face.uv[0], face.uv[2]);
							} else {
								uv_x = Math.min(face.uv[0], face.uv[2]);
							}
						} else {
							flip_y = !flip_y;
							if (flip_y) {
								uv_y = Math.max(face.uv[1], face.uv[3]);
							} else {
								uv_y = Math.min(face.uv[1], face.uv[3]);
							}
						}
					}

					let mirror_x = false;
					let mirror_y = false;
					if (face.uv[0] > face.uv[2]) {
						mirror_x = true;
						flipMinMax(UVAxis.X);
					}
					if (face.uv[1] > face.uv[3]) {
						mirror_y = true;
						flipMinMax(UVAxis.Y);
					}

					let uv_rot: IUvRot = 0;

					switch (face.rotation) {
						case 90: {
							uv_rot = 270;
							if ((mirror_x || mirror_y) && !(mirror_x && mirror_y)) {
								uv_rot = 90;
							}
							flipMinMax(UVAxis.Y);
							break;
						}
						case 180: {
							uv_rot = 180;
							flipMinMax(UVAxis.Y);
							flipMinMax(UVAxis.X);
							break;
						}
						case 270: {
							uv_rot = 90;
							if ((mirror_x || mirror_y) && !(mirror_x && mirror_y)) {
								uv_rot = 270;
							}
							flipMinMax(UVAxis.X);
							break;
						}
					}

					let layout_face: IUvFace = {
						offset: new oneLiner({x: Math.round(uv_x), y: Math.round(uv_y)}) as any,
						mirror: new oneLiner({x: mirror_x, y: mirror_y}) as any,
						angle: uv_rot,
					};
					if ("uv_lock" in face && face.uv_lock) {
						layout_face.lockUVs = true;
					}
					if ("transparent" in face && face.transparent) {
						layout_face.transparent = true;
					}
					node.shape.textureLayout[direction] = layout_face;
				}

			}
			function getNodeOffset(group: Group): ArrayVector3 | undefined {
				let cube = getMainShape(group);
				if (cube) {
					let center_pos = cube.from.slice().V3_add(cube.to).V3_divide(2, 2, 2);
					center_pos.V3_subtract(group.origin);
					return center_pos;
				} else {
					return group.original_offset;
				}
			}

			function isAttachedPiece(group: Group): group is AttachedPiece {
				return !!options.attachment && !isHeld(options.attachment) && isGamePiece(group) && group.parent instanceof Group && owners.get(group.parent) !== options.attachment;
			}
			// A held root shows its in-hand placement, the file keeps its own transform
			function isHeldRoot(group: Group): group is AttachedPiece {
				return !!options.attachment && isHeld(options.attachment) && options.attachment.children.includes(group.uuid);
			}
			// Pieces bound elsewhere are written back under their parent in the file, if that parent still gets written
			function getFileParent(group: Group): Group | undefined {
				let parent = OutlinerNode.uuids[(group as AttachedPiece).file_parent];
				if (!options.attachment || !(parent instanceof Group) || parent === group.parent) return;
				if (owners.get(parent) !== options.attachment) return;
				for (let node: OutlinerNode | 'root' = parent; node instanceof Group; node = node.parent) {
					if (!node.export || node === group) return;
				}
				return parent;
			}
			function getPiecesFiledUnder(group: Group): Group[] {
				return Group.all.filter(g => getFileParent(g) === group);
			}

			function compileNode(element: Group | Cube, name: string = element.name): BlockymodelNode | undefined {
				// Check the Export toggle immediately
    			if (!element.export) return undefined;
				// Attachment nodes belong to their own file, also when nested in another attachment
				if (owners.get(element) !== options.attachment) return undefined;
				let attached_piece = element instanceof Group && isAttachedPiece(element);
				let filed_piece = element instanceof Group && !!getFileParent(element);
				// The game cancels a held root's own transform, so edits to it can't be saved
				let held_root = element instanceof Group && isHeldRoot(element);
				let rotation = (attached_piece || filed_piece || held_root) ? (element as AttachedPiece).original_rotation ?? element.rotation : element.rotation;
				let euler = Reusable.euler1.set(
					Math.degToRad(rotation[0]),
					Math.degToRad(rotation[1]),
					Math.degToRad(rotation[2]),
					element.scene_object.rotation.order
				);
				let quaternion = Reusable.quat1.setFromEuler(euler);
				let orientation = new oneLiner({
					x: quaternion.x,
					y: quaternion.y,
					z: quaternion.z,
					w: quaternion.w,
				}) as IQuaternion;
				let origin = element.origin.slice() as ArrayVector3;
				let offset: ArrayVector3 = element instanceof Group ? getNodeOffset(element) : [0, 0, 0];
				if (element.parent instanceof Group) {
					origin.V3_subtract(element.parent.origin);
					let parent_offset = getNodeOffset(element.parent);
					// Children of a piece bound to a bone sit in the bone's frame, so the piece offset doesn't apply
					if (parent_offset && !isAttachedPiece(element.parent)) {
						origin.V3_subtract(parent_offset);
					}
				}
				let original_position = (element as AttachedPiece).original_position;
				if (original_position && (filed_piece || held_root || (attached_piece && original_position.some(v => v)))) {
					origin = original_position.slice() as ArrayVector3;
				}
				let node: BlockymodelNode = {
					id: node_id.toString(),
					name: name.replace(/^.+:/, ''),
					position: formatVector(origin),
					orientation,
					shape: {
						type: "none",
						offset: formatVector(offset),
						stretch: formatVector((element as Group & {original_stretch?: ArrayVector3}).original_stretch ?? [1, 1, 1]),
						settings: {
							isPiece: (element instanceof Group && (element as GroupHytale).is_piece) || false
						},
						textureLayout: {},
						unwrapMode: "custom",
						visible: fileVisible(element),
						doubleSided: false,
						shadingMode: "flat"
					},
				}
				node_id++;
				if (options.uuids) {
					node.uuid = element.uuid;
					node.fileHidden = (element as HiddenInFile).file_hidden;
					if (element instanceof Group) node.groupVisible = element.visibility;
				}

				if (element instanceof Cube) {
					turnNodeIntoBox(node, element as CubeHytale, element as CubeHytale);
				} else if ('children' in element) {
					let shape_count = 0;
					let child_cube_count = 0;
					for (let child of element.children ?? []) {
						if (!child.export) continue;
						let result: BlockymodelNode;
						if (qualifiesAsMainShape(child) && shape_count == 0) {
							turnNodeIntoBox(node, child as CubeHytale, element);
							shape_count++;

						} else if (child instanceof Cube) {
							child_cube_count++;
							result = compileNode(child, child.name + '--C'+child_cube_count);
						} else if (child instanceof Group) {
							result = compileNode(child)
						}
						if (result) {
							if (!node.children) node.children = [];
							node.children.push(result);
						}
					}
					for (let piece of getPiecesFiledUnder(element)) {
						let result = compileNode(piece);
						if (!result) continue;
						if (!node.children) node.children = [];
						node.children.push(result);
					}
				}

				return node;
			}
			let nodes: (Group | Cube)[] = Outliner.root.filter(node => node instanceof Group || node instanceof Cube);
			if (options.attachment instanceof Collection) {
				let collection = options.attachment as Collection;
				let in_collection = collection.getChildren();
				nodes = in_collection.filter(g => g instanceof Group && !getFileParent(g)) as Group[];
			}
			for (let node of nodes) {
				let compiled = compileNode(node);
				if (compiled) model.nodes.push(compiled);
			}

			if (!options.attachment && Project.export_path) {
				compileAttachmentList(model, PathModule.dirname(Project.export_path));
			}

			if (options.raw) {
				return model;
			} else {
				return compileJSON(model, Config.json_compile_options)
			}
		},
		// MARK: Parse
		parse(model: BlockymodelJSON, path: string, args: {attachment?: string, held?: boolean} = {}) {
			function parseVector(vec: IVector, fallback: ArrayVector3 = [0, 0, 0]): ArrayVector3 | undefined {
				if (!vec) return fallback;
				return Object.values(vec).slice(0, 3) as ArrayVector3;
			}
			const new_groups: Group[] = [];
			const existing_groups = Group.all.slice();

			// Bind to the main model, then down the attachment's parent chain. Same rule as in-game: non-piece nodes take over a name, pieces only claim free names
			const attach_targets = new Map<string, Group>();
			if (args.attachment) {
				let register = (group: Group, name: string) => {
					if (!isGamePiece(group) || !attach_targets.has(name)) attach_targets.set(name, group);
				};
				let own_collection = Collection.all.find(c => c.export_codec == 'blockymodel' && c.name == args.attachment);
				// Read before this parse adds nodes, so ownership is resolved once
				let owners = getAttachmentOwners();
				for (let group of existing_groups) {
					if (!owners.has(group)) register(group, group.name);
				}
				for (let collection of getAttachChain(own_collection)) {
					for (let group of existing_groups) {
						if (owners.get(group) !== collection) continue;
						// Pieces bound to a bone are merged into it
						if (isGamePiece(group) && group.parent instanceof Group && owners.get(group.parent) !== collection) continue;
						register(group, group.name.replace(/^.+:/, ''));
					}
				}
			}

			// Reuse snapshot uuids so undo history and animations keep their references
			const takeUuid = (uuid?: string) => uuid && !OutlinerNode.uuids[uuid] ? uuid : undefined;

			// Held items aren't merged: the whole model hangs off one bone, with the first root's transform cancelled
			let held: {bone?: Group, inverse: THREE.Quaternion, position: THREE.Vector3} | undefined;
			let first_root = model.nodes[0];
			if (args.attachment && args.held && first_root) {
				let o = first_root.orientation;
				let orientation = new THREE.Quaternion(o.x, o.y, o.z, o.w).normalize();
				let position = new THREE.Vector3(...parseVector(first_root.position));
				// A shapeless root cancels its children's frame, offset included (JellySquid fix, hytale fix/jellysquid/model-attachment-offsets)
				if (first_root.shape?.type == 'none') {
					position.add(new THREE.Vector3(...parseVector(first_root.shape.offset)).applyQuaternion(orientation));
				}
				held = {
					bone: attach_targets.get(isPieceNode(first_root) ? first_root.name : 'R-Attachment')
						// Like in-game, fall back to the model root
						?? existing_groups.find(g => g.parent == 'root' && !getOwningAttachment(g)),
					inverse: orientation.invert(),
					position,
				};
			}

			function parseNode(node: BlockymodelNode, parent_node: BlockymodelNode | null, parent_group: Group | 'root' = 'root', parent_offset?: ArrayVector3) {
				let held_root = !!held && !parent_node;

				// Attach shapeless groups marked with isPiece: true to matching bones, at any depth
				let file_parent = parent_group;
				let attachment_node: Group | undefined;
				if (args.attachment && !held && isPieceNode(node)) {
					attachment_node = attach_targets.get(node.name);
				}
				if (attachment_node) {
					parent_group = attachment_node;
					parent_node = null;
				}

				let quaternion = new THREE.Quaternion();
				quaternion.set(node.orientation.x, node.orientation.y, node.orientation.z, node.orientation.w);
				let rotation_euler = new THREE.Euler().setFromQuaternion(quaternion.normalize(), 'ZYX');
				let name = node.name;
				let offset: ArrayVector3 = node.shape?.offset ? parseVector(node.shape?.offset) : [0, 0, 0];
				let origin = parseVector(node.position);
				let original_position: ArrayVector3 | undefined;
				let rotation: ArrayVector3 = [
					Math.roundTo(Math.radToDeg(rotation_euler.x), 3),
					Math.roundTo(Math.radToDeg(rotation_euler.y), 3),
					Math.roundTo(Math.radToDeg(rotation_euler.z), 3),
				];
				let original_rotation: ArrayVector3 | undefined;
				if (attachment_node) {
					// The game discards an attached piece's own transform
					original_position = origin;
					original_rotation = rotation;
					origin = getBoneAnchor(attachment_node);
					rotation = [0, 0, 0];

				} else if (held_root && held) {
					// In-game: x = bone * (inverse(R0) * (x_item - P0))
					original_position = origin;
					original_rotation = rotation;
					let euler = new THREE.Euler().setFromQuaternion(held.inverse.clone().multiply(quaternion), 'ZYX');
					rotation = [euler.x, euler.y, euler.z].map(v => Math.roundTo(Math.radToDeg(v), 3)) as ArrayVector3;
					origin = new THREE.Vector3(...origin).sub(held.position).applyQuaternion(held.inverse).toArray() as ArrayVector3;
					if (held.bone) {
						origin.V3_add(getBoneAnchor(held.bone));
						parent_group = held.bone;
					}

				} else if (parent_offset && parent_group instanceof Group) {
					origin.V3_add(parent_offset);
					origin.V3_add(parent_group.origin);
				}

				let group: Group | null = null;
				if (!node.shape?.settings?.isStaticBox) {
					group = new Group({
						name,
						autouv: 1,
						origin,
						rotation,
						// In-game a hidden node only hides its own shape, so attachments keep its children visible
						visibility: node.groupVisible ?? (!!args.attachment || node.shape?.visible != false),
					}, takeUuid(node.uuid));
					
					new_groups.push(group);
					group.addTo(parent_group);

					if (!parent_node && args.attachment) {
						group.name = args.attachment + ':' + group.name;
						group.color = 1;
					}
					group.init();
					let custom_data = {
						is_piece: node.shape?.settings?.isPiece ?? false,
						file_hidden: node.fileHidden ?? node.shape?.visible == false,
						original_position,
						original_offset: offset,
						// Unused in-game on shapeless nodes, but kept so files round-trip
						original_stretch: node.shape?.type == 'none' ? parseVector(node.shape.stretch, [1, 1, 1]) : undefined,
						original_rotation,
						file_parent: attachment_node && file_parent instanceof Group ? file_parent.uuid : '',
					};
					group.extend(custom_data as any);
				} else {
					name = name.replace(/--C\d+$/, '');
				}


				if (node.shape.type != 'none') {
					let size = parseVector(node.shape.settings.size);
					let stretch = parseVector(node.shape.stretch, [1, 1, 1]);
					if (node.shape.type == 'quad') {
						let axis = node.shape.settings.normal?.substring(1) ?? 'Z';
						if (axis == 'X') {
							size = [0, size[1], size[0]];
						} else if (axis == 'Y') {
							size.splice('XYZ'.indexOf(axis), 0, 0);
						} else if (axis == 'Z') {
							size[2] = 0;
						}
					}

					let cube = new Cube({
						name,
						autouv: 1,
						box_uv: false,
						visibility: node.shape.visible != false,
						rotation: [0, 0, 0],
						stretch,
						from: [
							-size[0]/2 + origin[0] + offset[0],
							-size[1]/2 + origin[1] + offset[1],
							-size[2]/2 + origin[2] + offset[2],
						],
						to: [
							size[0]/2 + origin[0] + offset[0],
							size[1]/2 + origin[1] + offset[1],
							size[2]/2 + origin[2] + offset[2],
						]
					}, takeUuid(group ? node.shapeUuid : node.uuid));
					cube.extend({file_hidden: node.fileHidden ?? node.shape.visible == false} as Partial<HiddenInFile>);
					if (group) {
						group.color = cube.color;
						cube.origin.V3_set(
							Math.lerp(cube.from[0], cube.to[0], 0.5),
							Math.lerp(cube.from[1], cube.to[1], 0.5),
							Math.lerp(cube.from[2], cube.to[2], 0.5),
						)
					} else {
						cube.extend({
							origin,
							rotation,
						})
					}

					// Properties
					cube.extend({
						// @ts-ignore
						shading_mode: node.shape.shadingMode,
						double_sided: node.shape.doubleSided,
					})

					let temp: number;
					function switchIndices(arr: ArrayVector3 | ArrayVector2, i1: number, i2: number) {
						temp = arr[i1];
						arr[i1] = arr[i2];
						arr[i2] = temp;
					}
					enum HytaleDirection {
						back = "back",
						front = "front",
						left = "left",
						right = "right",
						top = "top",
						bottom = "bottom",
					}
					const HytaleToBBDirection = {
						back: "north",
						front: "south",
						left: "west",
						right: "east",
						top: "up",
						bottom: "down",
					}
					const normal_faces: Record<QuadNormal, string> = {
						'-X': 'west',
						'+X': 'east',
						'-Y': 'down',
						'+Y': 'up',
						'-Z': 'north',
						'+Z': 'south',
					}

					// UV
					function resetFace(face_name: string) {
						cube.faces[face_name].texture = null;
						cube.faces[face_name].uv = [0, 0, 0, 0];
					}
					if (node.shape.settings.size) {
						function parseUVVector(vec: {x: number, y: number}, fallback: ArrayVector2 = [0, 0]): ArrayVector2 {
							if (!vec) return fallback;
							return Object.values(vec).slice(0, 2) as ArrayVector2;
						}
						let normal_face = node.shape.type == 'quad' && normal_faces[node.shape.settings.normal];
						for (let key in HytaleDirection) {
							let face_name = HytaleToBBDirection[key];
							let uv_source = node.shape.textureLayout[key];
							if (normal_face == face_name) {
								if (face_name != 'south') resetFace('south');
								uv_source = node.shape.textureLayout['front'];
							}
							if (!uv_source) {
								resetFace(face_name);
								continue;
							}
							let uv_offset = parseUVVector(uv_source.offset) as ArrayVector2;
							let uv_size = [
								size[0],
								size[1],
							] as ArrayVector2;
							let uv_mirror = [
								uv_source.mirror.x ? -1 : 1,
								uv_source.mirror.y ? -1 : 1,
							] as ArrayVector2;
							let uv_rotation = uv_source.angle;

							switch (key) {
								case 'left': {
									uv_size[0] = size[2];
									break;
								}
								case 'right': {
									uv_size[0] = size[2];
									break;
								}
								case 'top': {
									uv_size[1] = size[2];
									break;
								}
								case 'bottom': {
									uv_size[1] = size[2];
									break;
								}
							}
							let result: [number, number, number, number] = [0,0,0,0];
							switch (uv_rotation) {
								case 90: {
									switchIndices(uv_size, 0, 1);
									switchIndices(uv_mirror, 0, 1);
									uv_mirror[0] *= -1;
									result = [
										uv_offset[0],
										uv_offset[1] + uv_size[1] * uv_mirror[1],
										uv_offset[0] + uv_size[0] * uv_mirror[0],
										uv_offset[1],
									];
									break;
								}
								case 270: {
									switchIndices(uv_size, 0, 1);
									switchIndices(uv_mirror, 0, 1);
									uv_mirror[1] *= -1;
									result = [
										uv_offset[0] + uv_size[0] * uv_mirror[0],
										uv_offset[1],
										uv_offset[0],
										uv_offset[1] + uv_size[1] * uv_mirror[1],
									];
									break;
								}
								case 180: {
									uv_mirror[0] *= -1;
									uv_mirror[1] *= -1;
									result = [
										uv_offset[0] + uv_size[0] * uv_mirror[0],
										uv_offset[1] + uv_size[1] * uv_mirror[1],
										uv_offset[0],
										uv_offset[1],
									];
									break;
								}
								case 0: {
									result = [
										uv_offset[0],
										uv_offset[1],
										uv_offset[0] + uv_size[0] * uv_mirror[0],
										uv_offset[1] + uv_size[1] * uv_mirror[1],
									];
									break;
								}
							}
							cube.faces[face_name].rotation = uv_rotation;
							cube.faces[face_name].uv = result;
							// @ts-ignore
							cube.faces[face_name].uv_lock = uv_source.lockUVs == true;
							// @ts-ignore
							cube.faces[face_name].transparent = uv_source.transparent == true;
						}
					}

					cube.addTo(group || parent_group).init();
				}

				if (node.children?.length && group instanceof Group) {
					if (attachment_node) {
						offset = [0, 0, 0];
					}
					for (let child of node.children) {
						parseNode(child, node, group, offset);
					}
				}
			}

			for (let node of model.nodes) {
				// Roots
				parseNode(node, null);
			}
			
			let new_textures: Texture[] = [];
			if (isApp && path) {
				let project = Project;
				let dirname = PathModule.dirname(path);
				let model_file_name = pathToName(path, false);
				let fs = requireNativeModule('fs');

				// Discover and load textures
				let texture_paths = discoverTexturePaths(dirname, model_file_name);
				if (texture_paths.length > 0 && !args.attachment) {
					new_textures = loadTexturesFromPaths(texture_paths, Project.name);
				} else if (texture_paths.length > 0) {
					let new_paths = texture_paths.filter(p => !Texture.all.find(t => t.path == p));
					new_textures = loadTexturesFromPaths(new_paths);
				}

				// If no textures found automatically, prompt user to import
				if (new_textures.length === 0 && !args.attachment) {
					setTimeout(() => {
						if (Project !== project) return;
						promptForTextures(dirname);
					}, 100);
				}

				if (!args?.attachment && settings.auto_load_hytale_animations.value) {
					let listener = Blockbench.on('select_mode', ({mode}) => {
						if (mode.id != 'animate' || project != Project) return;
						listener.delete();
						let anim_path = PathModule.resolve(dirname, '../Animations/')
						try {
							let anim_folders = fs.existsSync(anim_path) ? fs.readdirSync(anim_path) : [];
							for (let folder of anim_folders) {
								if (folder.includes('.')) continue;
								let path = PathModule.resolve(anim_path, folder);
								let anim_files = fs.readdirSync(path);
								for (let file_name of anim_files) {
									if (file_name.match(/\.blockyanim$/i)) {
										let file_path = PathModule.resolve(path, file_name);
										let content = fs.readFileSync(file_path, 'utf-8');
										let json = autoParseJSON(content);
										parseAnimationFile({name: file_name, path: file_path}, json)
									}
								}
							}
						} catch (err) {
							console.error(err);
						}
					});
				}
			}
			if (!args.attachment && model.attachments && isApp && path) {
				loadAttachmentList(model, PathModule.dirname(path));
			}

			return {new_groups, new_textures};
		},
		// MARK: Other
		async export(options?: CompileOptions) {
			if (Object.keys(this.export_options).length) {
				let result = await this.promptExportOptions();
				if (result === null) return;
			}
			Blockbench.export({
				resource_id: 'model',
				type: this.name,
				extensions: [this.extension],
				name: this.fileName(),
				startpath: this.startPath(),
				content: this.compile(options),
				custom_writer: isApp ? (a, b) => this.write(a, b) : null,
			}, path => this.afterDownload(path))
		},
		async exportCollection(collection: Collection) {
			if (isUnloaded(collection)) return;
			this.context = collection;
			if (collection.export_path) markSelfWrite(collection.export_path);
			await this.export({attachment: collection});
			if ("saved" in collection) collection.saved = true;
			this.context = null;
		},
		async writeCollection(collection: Collection) {
			if (isUnloaded(collection)) return;
			this.context = collection;
			if (collection.export_path) markSelfWrite(collection.export_path);
			this.write(this.compile({attachment: collection}), collection.export_path);
			if ("saved" in collection) collection.saved = true;
			this.context = null;
		},
	})
	let export_action = new Action('export_blockymodel', {
		name: 'Export Hytale Blockymodel',
		description: 'Export a blockymodel file',
		icon: 'icon-format_hytale',
		category: 'file',
		condition: {formats: FORMAT_IDS},
		click: function () {
			codec.export()
		}
	})
	codec.export_action = export_action;
	track(codec, export_action);
	MenuBar.menus.file.addAction(export_action, 'export.1');

	
	let hook = Blockbench.on('quick_save_model', () => {
		if (FORMAT_IDS.includes(Format.id) == false) return;
		if (Project.export_path) markSelfWrite(Project.export_path);
		for (let collection of Collection.all) {
			if (collection.export_codec != codec.id) continue;
			if (isUnloaded(collection)) continue;
			codec.writeCollection(collection);
		}
	});
	track(hook);

	return codec;
}
