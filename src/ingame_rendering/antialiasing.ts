// Port of the game's anti-aliasing at its default settings: FXAA 3.11 quality preset 20 with green as luma,
// then a light sharpen (PostEffectFS.glsl, FXAA_inc.glsl, PostEffectProgram.cs)
import { FullscreenQuad, withRendererState } from "./passes";

// The canvas holds premultiplied alpha over Blockbench's background, so every channel is filtered alike
const FXAA_SHARPEN_FRAGMENT = `
uniform sampler2D tColor;
uniform vec2 uPixelSize;
varying vec2 vUv;

const float EDGE_THRESHOLD = 0.15;
const float EDGE_THRESHOLD_MIN = 0.0;
const float SUBPIX = 0.0;
const float P0 = 1.5;
const float P1 = 2.0;
const float P2 = 8.0;
const float SHARPEN_STRENGTH = 0.1;

float luma(vec2 uv) {
	return texture2D(tColor, uv).g;
}
float lumaOffset(vec2 uv, vec2 offset) {
	return luma(uv + offset * uPixelSize);
}

vec4 fxaa(vec2 posM) {
	vec2 rcpFrame = uPixelSize;
	vec4 rgbyM = texture2D(tColor, posM);
	float lumaM = rgbyM.g;
	float lumaS = lumaOffset(posM, vec2(0.0, 1.0));
	float lumaE = lumaOffset(posM, vec2(1.0, 0.0));
	float lumaN = lumaOffset(posM, vec2(0.0, -1.0));
	float lumaW = lumaOffset(posM, vec2(-1.0, 0.0));
	float maxSM = max(lumaS, lumaM);
	float minSM = min(lumaS, lumaM);
	float maxESM = max(lumaE, maxSM);
	float minESM = min(lumaE, minSM);
	float maxWN = max(lumaN, lumaW);
	float minWN = min(lumaN, lumaW);
	float rangeMax = max(maxWN, maxESM);
	float rangeMin = min(minWN, minESM);
	float range = rangeMax - rangeMin;
	if (range < max(EDGE_THRESHOLD_MIN, rangeMax * EDGE_THRESHOLD)) return rgbyM;

	float lumaNW = lumaOffset(posM, vec2(-1.0, -1.0));
	float lumaSE = lumaOffset(posM, vec2(1.0, 1.0));
	float lumaNE = lumaOffset(posM, vec2(1.0, -1.0));
	float lumaSW = lumaOffset(posM, vec2(-1.0, 1.0));
	float lumaNS = lumaN + lumaS;
	float lumaWE = lumaW + lumaE;
	float subpixRcpRange = 1.0 / range;
	float subpixNSWE = lumaNS + lumaWE;
	float edgeHorz1 = (-2.0 * lumaM) + lumaNS;
	float edgeVert1 = (-2.0 * lumaM) + lumaWE;
	float lumaNESE = lumaNE + lumaSE;
	float lumaNWNE = lumaNW + lumaNE;
	float edgeHorz2 = (-2.0 * lumaE) + lumaNESE;
	float edgeVert2 = (-2.0 * lumaN) + lumaNWNE;
	float lumaNWSW = lumaNW + lumaSW;
	float lumaSWSE = lumaSW + lumaSE;
	float edgeHorz4 = (abs(edgeHorz1) * 2.0) + abs(edgeHorz2);
	float edgeVert4 = (abs(edgeVert1) * 2.0) + abs(edgeVert2);
	float edgeHorz3 = (-2.0 * lumaW) + lumaNWSW;
	float edgeVert3 = (-2.0 * lumaS) + lumaSWSE;
	float edgeHorz = abs(edgeHorz3) + edgeHorz4;
	float edgeVert = abs(edgeVert3) + edgeVert4;
	float subpixNWSWNESE = lumaNWSW + lumaNESE;
	float lengthSign = rcpFrame.x;
	bool horzSpan = edgeHorz >= edgeVert;
	float subpixA = subpixNSWE * 2.0 + subpixNWSWNESE;
	if (!horzSpan) lumaN = lumaW;
	if (!horzSpan) lumaS = lumaE;
	if (horzSpan) lengthSign = rcpFrame.y;
	float subpixB = (subpixA * (1.0 / 12.0)) - lumaM;
	float gradientN = lumaN - lumaM;
	float gradientS = lumaS - lumaM;
	float lumaNN = lumaN + lumaM;
	float lumaSS = lumaS + lumaM;
	bool pairN = abs(gradientN) >= abs(gradientS);
	float gradient = max(abs(gradientN), abs(gradientS));
	if (pairN) lengthSign = -lengthSign;
	float subpixC = clamp(abs(subpixB) * subpixRcpRange, 0.0, 1.0);

	vec2 posB = posM;
	vec2 offNP = vec2(horzSpan ? rcpFrame.x : 0.0, horzSpan ? 0.0 : rcpFrame.y);
	if (!horzSpan) posB.x += lengthSign * 0.5;
	if (horzSpan) posB.y += lengthSign * 0.5;
	vec2 posN = posB - offNP * P0;
	vec2 posP = posB + offNP * P0;
	float subpixD = ((-2.0) * subpixC) + 3.0;
	float lumaEndN = luma(posN);
	float subpixE = subpixC * subpixC;
	float lumaEndP = luma(posP);
	if (!pairN) lumaNN = lumaSS;
	float gradientScaled = gradient * 1.0 / 4.0;
	float lumaMM = lumaM - lumaNN * 0.5;
	float subpixF = subpixD * subpixE;
	bool lumaMLTZero = lumaMM < 0.0;
	lumaEndN -= lumaNN * 0.5;
	lumaEndP -= lumaNN * 0.5;
	bool doneN = abs(lumaEndN) >= gradientScaled;
	bool doneP = abs(lumaEndP) >= gradientScaled;
	if (!doneN) posN -= offNP * P1;
	bool doneNP = (!doneN) || (!doneP);
	if (!doneP) posP += offNP * P1;
	if (doneNP) {
		if (!doneN) lumaEndN = luma(posN) - lumaNN * 0.5;
		if (!doneP) lumaEndP = luma(posP) - lumaNN * 0.5;
		doneN = abs(lumaEndN) >= gradientScaled;
		doneP = abs(lumaEndP) >= gradientScaled;
		if (!doneN) posN -= offNP * P2;
		if (!doneP) posP += offNP * P2;
	}

	float dstN = horzSpan ? posM.x - posN.x : posM.y - posN.y;
	float dstP = horzSpan ? posP.x - posM.x : posP.y - posM.y;
	bool goodSpanN = (lumaEndN < 0.0) != lumaMLTZero;
	bool goodSpanP = (lumaEndP < 0.0) != lumaMLTZero;
	float spanLengthRcp = 1.0 / (dstP + dstN);
	bool goodSpan = dstN < dstP ? goodSpanN : goodSpanP;
	float subpixG = subpixF * subpixF;
	float pixelOffset = (min(dstN, dstP) * (-spanLengthRcp)) + 0.5;
	float pixelOffsetSubpix = max(goodSpan ? pixelOffset : 0.0, subpixG * SUBPIX);
	if (!horzSpan) posM.x += pixelOffsetSubpix * lengthSign;
	if (horzSpan) posM.y += pixelOffsetSubpix * lengthSign;
	return texture2D(tColor, posM);
}

void main() {
	vec4 color = fxaa(vUv);
	// Sharpens against the neighbours before FXAA, to make up for its blur
	vec4 sum = (4.0 * SHARPEN_STRENGTH + 1.0) * color
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(-uPixelSize.x, 0.0))
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(0.0, -uPixelSize.y))
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(0.0, uPixelSize.y))
		- SHARPEN_STRENGTH * texture2D(tColor, vUv + vec2(uPixelSize.x, 0.0));
	float alpha = clamp(sum.a, 0.0, 1.0);
	gl_FragColor = vec4(clamp(sum.rgb, 0.0, alpha), alpha);
}`;

export class GameAntialiasing {
	private copies = new Map<THREE.WebGLRenderer, THREE.DataTexture>();
	private quad = new FullscreenQuad();
	private material = this.quad.material(FXAA_SHARPEN_FRAGMENT, {tColor: {value: null}, uPixelSize: {value: new THREE.Vector2()}});

	private getCopy(renderer: THREE.WebGLRenderer): THREE.DataTexture {
		let size = renderer.getDrawingBufferSize(new THREE.Vector2());
		let copy = this.copies.get(renderer);
		if (copy && copy.image.width == size.x && copy.image.height == size.y) return copy;
		copy?.dispose();
		copy = new THREE.DataTexture(new Uint8Array(size.x * size.y * 4), size.x, size.y, THREE.RGBAFormat);
		copy.minFilter = THREE.LinearFilter;
		copy.magFilter = THREE.LinearFilter;
		this.copies.set(renderer, copy);
		return copy;
	}

	/** Anti-aliases and sharpens what the renderer last drew to its canvas */
	render(renderer: THREE.WebGLRenderer) {
		let copy = this.getCopy(renderer);
		withRendererState(renderer, canvas_target => {
			renderer.setRenderTarget(canvas_target);
			renderer.copyFramebufferToTexture(new THREE.Vector2(0, 0), copy);
			this.material.uniforms.tColor.value = copy;
			this.material.uniforms.uPixelSize.value.set(1 / copy.image.width, 1 / copy.image.height);
			this.quad.draw(renderer, this.material, canvas_target);
		});
	}

	dispose() {
		this.copies.forEach(copy => copy.dispose());
		this.copies.clear();
		this.quad.dispose();
	}
}
