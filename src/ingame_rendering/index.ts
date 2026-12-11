import { track } from "../cleanup";
import { FORMAT_IDS, isHytaleFormat } from "../formats";
import type { CubeHytale } from "../blockymodel";
import { FRAGMENT_SHADER, PASS_COLOR, SHADING_MODE_IDS, ShadingMode, VERTEX_SHADER } from "./shading";
import { GameBloom } from "./bloom";
import { GameGBuffer } from "./gbuffer";
import { GameSSAO } from "./ssao";
import { GameAntialiasing } from "./antialiasing";
import { IN_GAME_LAYER } from "./passes";

interface Environment {
	name: string
	// Static light of entities there (ChunkGrid.GetLightColorAtBlockPosition)
	light: number
	// The world renders deferred with SSAO, then anti-aliases and adds bloom; the UI previews render forward with none of it
	world: boolean
}
const ENVIRONMENTS: Record<string, Environment> = {
	world_day: {name: 'World, Day', light: 1, world: true},
	// Sunlight bottoms out at 0.125 (WeatherModule.MinSunLightDarkness), and the night sky adds no ambient light
	world_night: {name: 'World, Night', light: 0.125, world: true},
	ui_preview: {name: 'Inventory and Character Preview', light: 1, world: false},
};

export function setupInGameRendering() {
	// Shared by every in-game material so one change updates them all
	const static_light = {value: new THREE.Vector3(1, 1, 1)};
	const pass = {value: PASS_COLOR};
	const variants = new WeakMap<THREE.Material, Map<string, THREE.ShaderMaterial>>();
	const all_variants = new Set<THREE.ShaderMaterial>();
	const gbuffer = new GameGBuffer(pass);
	const ssao = new GameSSAO();
	const antialiasing = new GameAntialiasing();
	const bloom = new GameBloom();
	let environment = ENVIRONMENTS.world_day;

	function prepareShader(shader: string): string {
		let renderer = Preview.selected?.renderer;
		if (settings.antialiasing_bleed_fix.value == false || renderer?.capabilities.isWebGL2 != true) {
			shader = shader.replace(/centroid /g, '');
		}
		return shader;
	}

	function getVariant(original: THREE.ShaderMaterial, mode: ShadingMode, side: THREE.Side): THREE.ShaderMaterial {
		let map = variants.get(original);
		if (!map) {
			map = new Map();
			variants.set(original, map);
		}
		let key = mode + '_' + side;
		let material = map.get(key);
		if (!material) {
			material = new THREE.ShaderMaterial({
				uniforms: {
					// Same uniform object as the texture's material, so image swaps and flipbooks carry over
					map: original.uniforms.map,
					uStaticLight: static_light,
					uPass: pass,
				},
				defines: {SHADING_MODE: SHADING_MODE_IDS[mode] ?? 0},
				vertexShader: prepareShader(VERTEX_SHADER),
				fragmentShader: prepareShader(FRAGMENT_SHADER),
				side,
				transparent: true,
				clipping: true,
				// Two outputs, for the geometry pass of the post effects
				glslVersion: THREE.GLSL3,
			});
			material.extensions.derivatives = true;
			material.name = original.name;
			map.set(key, material);
			all_variants.add(material);
		}
		material.blending = original.blending;
		return material;
	}

	function isActive(): boolean {
		return in_game_toggle.value && isHytaleFormat() && Project?.view_mode == 'textured';
	}

	function updateFaces() {
		if (Project && isHytaleFormat()) Canvas.updateAllFaces();
	}

	interface Options {
		enabled: boolean
		environment: string
		ambient_occlusion: boolean
		bloom: boolean
		antialiasing: boolean
	}
	let options: Options = {enabled: false, environment: 'world_day', ambient_occlusion: true, bloom: true, antialiasing: true};
	function applyOptions(result: Partial<Options>) {
		options = {...options, ...result};
		environment = ENVIRONMENTS[options.environment] ?? ENVIRONMENTS.world_day;
		static_light.value.setScalar(environment.light);
	}
	const isWorld = (form: Partial<Options>) => ENVIRONMENTS[form.environment ?? '']?.world == true;

	// A toggle with a settings dropdown, like Mirror Painting, shown next to the view mode button
	let in_game_toggle = new Toggle('hytale_in_game_rendering', {
		name: 'In-Game Rendering',
		description: 'Render the textured view like the game does: model shading, and in the world its ambient occlusion and the glow of fullbright parts',
		icon: 'sports_esports',
		category: 'view',
		condition: {formats: FORMAT_IDS},
		default: false,
		tool_config: new ToolConfig('hytale_in_game_rendering', {
			title: 'In-Game Rendering',
			width: 320,
			form: {
				enabled: {type: 'checkbox', label: 'menu.mirror_painting.enabled', value: false, style: 'toggle_switch'},
				environment: {
					type: 'select', label: 'Environment', value: 'world_day',
					description: 'Where to see the model: outdoors in the world by day or night, or in the inventory and character preview, which has no post effects',
					options: Object.fromEntries(Object.entries(ENVIRONMENTS).map(([id, option]) => [id, option.name])),
				},
				ambient_occlusion: {
					type: 'checkbox', label: 'Ambient Occlusion', value: true, style: 'toggle_switch', condition: isWorld,
					description: 'Darkening in creases and where the model meets the ground',
				},
				bloom: {
					type: 'checkbox', label: 'Glow', value: true, style: 'toggle_switch', condition: isWorld,
					description: 'The bloom around fullbright parts and bright colours',
				},
				antialiasing: {
					type: 'checkbox', label: 'Anti-Aliasing', value: true, style: 'toggle_switch', condition: isWorld,
					description: "The game's FXAA and sharpening",
				},
			},
			onFormChange(result) {
				applyOptions(result as Partial<Options>);
				if (in_game_toggle.value != options.enabled) in_game_toggle.trigger();
			}
		}),
		onChange(value) {
			if (this.tool_config) this.tool_config.options.enabled = value;
			// Like a view mode of its own, so it shows the textured view
			if (value && Project && Project.view_mode != 'textured') {
				(BarItems.view_mode as BarSelect).change('textured');
			}
			updateFaces();
		}
	});
	track(in_game_toggle);
	if (in_game_toggle.tool_config) applyOptions(in_game_toggle.tool_config.options as Partial<Options>);
	MenuBar.menus.view.addAction(in_game_toggle, '#viewport');

	// Other view modes switch it off, as they would in Blender
	let view_mode_listener = Blockbench.on('change_view_mode', ({view_mode}: {view_mode: string}) => {
		if (in_game_toggle.value && view_mode != 'textured') in_game_toggle.trigger();
	});
	track(view_mode_listener);

	const BUTTON_CLASS = 'hytale_in_game_button';
	let style = Blockbench.addCSS(`
		.preview .preview_menu .tool.${BUTTON_CLASS} { width: 48px; }
		.preview .preview_menu .tool.${BUTTON_CLASS}.hytale_hidden { display: none !important; }
	`);
	track(style);

	// Split screen previews are made on demand, so each gets its button on its first frame
	let previews_with_button = new WeakSet<Preview>();
	let buttons_hidden = false;
	function addButton(preview: Preview) {
		let view_mode_button = preview.node.querySelector('.preview_menu .preview_view_mode_menu');
		if (!view_mode_button) return;
		previews_with_button.add(preview);
		let node = in_game_toggle.getNode(false);
		// Shown on one preview only in split screen, like the view mode button
		node.classList.add(BUTTON_CLASS, 'one_is_enough');
		node.classList.toggle('hytale_hidden', buttons_hidden);
		if (Preview.split_screen.enabled && preview != Preview.split_screen.previews[0]) node.style.display = 'none';
		let arrow = node.querySelector<HTMLElement>('.action_more_options');
		if (arrow) arrow.onclick = event => {
			event.stopPropagation();
			let config = in_game_toggle.tool_config;
			if (!config) return;
			config.show(node);
			// Right-aligned under the button, like the view options
			config.object.style.left = 'auto';
			config.object.style.right = (window.innerWidth - preview.node.getBoundingClientRect().right) + 'px';
		};
		view_mode_button.after(node);
	}
	function updateButtons() {
		for (let preview of Preview.all) {
			if (!previews_with_button.has(preview)) addButton(preview);
		}
		let hidden = !isHytaleFormat();
		if (hidden == buttons_hidden) return;
		buttons_hidden = hidden;
		document.querySelectorAll(`.${BUTTON_CLASS}`).forEach(node => node.classList.toggle('hytale_hidden', hidden));
	}
	updateButtons();
	track(
		Blockbench.on('select_project', updateButtons),
		Blockbench.on('unselect_project', updateButtons),
	);
	track({
		delete() {
			document.querySelectorAll(`.${BUTTON_CLASS}`).forEach(node => node.remove());
			in_game_toggle.tool_config?.delete();
		}
	});

	function swapMaterials({element}: {element: OutlinerElement}) {
		if (!(element instanceof Cube)) return;
		let cube = element as CubeHytale;
		let mesh = cube.mesh as THREE.Mesh;
		if (!isActive()) {
			mesh.layers.disable(IN_GAME_LAYER);
			return;
		}
		// The game reverses the winding of mirrored cubes (ModelRenderer.Geometry.cs), so their faces still point outward
		let mirrored = cube.stretch.filter(value => value < 0).length % 2 == 1;
		let side = cube.double_sided ? THREE.DoubleSide : (mirrored ? THREE.BackSide : THREE.FrontSide);
		let swap = (material: THREE.Material) => {
			if (!(material instanceof THREE.ShaderMaterial) || !material.uniforms.map) return material;
			return getVariant(material, cube.shading_mode, side);
		};
		mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
		mesh.layers.enable(IN_GAME_LAYER);
	}
	// Geometry too, since stretch decides which side faces outward
	Cube.preview_controller.on('update_faces', swapMaterials);
	Cube.preview_controller.on('update_geometry', swapMaterials);

	// The world's post effects go on top of every frame, after all previews have rendered, in the game's order
	let post_listener = Blockbench.on('render_frame', () => {
		updateButtons();
		if (!isActive() || !environment.world) return;
		let unit_scale = 1 / (Format.block_size ?? 64);
		for (let preview of Preview.all) {
			if (!preview.canvas.isConnected) continue;
			// One extra draw of the cubes serves both SSAO and bloom
			let buffer = (options.ambient_occlusion || options.bloom) ? gbuffer.render(preview.renderer, Canvas.scene, preview.camera) : null;
			let ao = (buffer && options.ambient_occlusion) ? ssao.render(preview.renderer, preview.camera, buffer, unit_scale) : ssao.no_occlusion;
			if (options.antialiasing) antialiasing.render(preview.renderer);
			if (buffer && options.bloom) bloom.render(preview.renderer, buffer, ao);
		}
	});
	track(post_listener);

	track({
		delete() {
			Cube.preview_controller.removeListener('update_faces', swapMaterials);
			Cube.preview_controller.removeListener('update_geometry', swapMaterials);
			let was_active = in_game_toggle.value;
			in_game_toggle.value = false;
			if (was_active) updateFaces();
			all_variants.forEach(material => material.dispose());
			all_variants.clear();
			gbuffer.dispose();
			ssao.dispose();
			antialiasing.dispose();
			bloom.dispose();
		}
	});
}
