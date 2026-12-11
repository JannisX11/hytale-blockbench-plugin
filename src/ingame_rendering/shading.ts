import type { CubeHytale } from "../blockymodel";

export type ShadingMode = CubeHytale['shading_mode'];

// Matches the game's ShadingMode enum (HytaleClient/Graphics/ShadingMode.cs)
export const SHADING_MODE_IDS: Record<ShadingMode, number> = {
	standard: 0,
	flat: 1,
	fullbright: 2,
	reflective: 3,
};

// What the in-game materials draw: the shaded model, or its normals and lit colour for the post effects
export const PASS_COLOR = 0;
export const PASS_GBUFFER = 1;

// The game darkens surfaces by SSAO less the brighter they are (DeferredFS.glsl). Sun occlusion is 1 for entities outdoors
export const AO_EXPONENT = `
const vec3 BRIGHTNESS_COEFFICIENTS = vec3(0.299, 0.587, 0.114);
const float SUN_OCCLUSION = 1.0;
float aoBrightness(vec3 albedo) {
	return min(0.5, dot(BRIGHTNESS_COEFFICIENTS, albedo));
}
float aoExponent(float brightness) {
	return (2.5 - SUN_OCCLUSION) * (1.0 - brightness);
}`;

// Port of the game's BlockyModel shading (BlockyModelVS/FS.glsl, computeSimpleLightColor)
export const VERTEX_SHADER = `
attribute float highlight;
#include <common>
#include <clipping_planes_pars_vertex>

centroid varying vec2 vUv;
varying vec3 vPositionWS;
varying float lift;

void main() {
	if (highlight == 2.0) {
		lift = 0.22;
	} else if (highlight == 1.0) {
		lift = 0.1;
	} else {
		lift = 0.0;
	}
	vUv = uv;
	vPositionWS = (modelMatrix * vec4(position, 1.0)).xyz;
	vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
	#include <clipping_planes_vertex>
	gl_Position = projectionMatrix * mvPosition;
}`;

export const FRAGMENT_SHADER = `
#include <common>
#include <clipping_planes_pars_fragment>
${AO_EXPONENT}

uniform sampler2D map;
uniform vec3 uStaticLight;
uniform int uPass;

// GLSL 3 outputs, so the geometry pass writes both targets at once; the canvas takes only the first
layout(location = 0) out highp vec4 pc_fragColor;
layout(location = 1) out highp vec4 outLit;
#define gl_FragColor pc_fragColor

centroid varying vec2 vUv;
varying vec3 vPositionWS;
varying float lift;

void main() {
	vec4 color = texture2D(map, vUv);
	if (color.a == 0.0) discard;

	// Same face normal as the game: from screen-space derivatives, so back faces shade as seen
	vec3 normalWS = normalize(cross(dFdx(vPositionWS), dFdy(vPositionWS)));

	vec3 light;
#if SHADING_MODE == 1
	light = uStaticLight;
#elif SHADING_MODE == 2
	light = vec3(1.0);
#else
	float lightExpositionVertical = 0.4 * clamp(normalWS.y, 0.0, 1.0);
	float lightExpositionHorizontal = 0.2 * abs(normalWS.z);
	light = uStaticLight * (0.6 + max(lightExpositionVertical, lightExpositionHorizontal));
#endif
	vec3 lit = color.rgb * light;

	if (uPass == ${PASS_GBUFFER}) {
		// View-space normal, its length carrying what SSAO needs: 2 for no SSAO (fullbright), else 1 + brightness
		vec3 normalVS = normalize(mat3(viewMatrix) * normalWS);
	#if SHADING_MODE == 2
		gl_FragColor = vec4(normalVS * 2.0, 1.0);
	#else
		gl_FragColor = vec4(normalVS * (1.0 + aoBrightness(color.rgb)), 1.0);
	#endif
		outLit = vec4(lit, 1.0);
	} else {
		gl_FragColor = vec4(lift + lit, color.a);

		// Blockbench's hover and selection highlight
		if (lift > 0.2) {
			gl_FragColor.r = gl_FragColor.r * 0.6;
			gl_FragColor.g = gl_FragColor.g * 0.7;
		}
	}
	#include <clipping_planes_fragment>
}`;
