#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const designPath = argOf('--design', null);
const outputPath = argOf('--output', null);
const assetDirectory = argOf('--assets', null);

if (!designPath || !outputPath) {
  console.error('Usage: render-figma-html.mjs --design <node.json> --output <index.html> [--assets <dir>]');
  process.exit(1);
}

const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
const rootBox = design.absoluteBoundingBox || { x: 0, y: 0, width: 375, height: 812 };

const assetFileName = (nodeId, extension) => nodeId.replace(/[^a-zA-Z0-9]/g, '_') + '.' + extension;

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function colorToRgba(color, extraOpacity) {
  if (!color) return 'rgba(0,0,0,0)';
  const r = Math.round(Math.max(0, Math.min(1, color.r || 0)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, color.g || 0)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, color.b || 0)) * 255);
  const baseAlpha = color.a === undefined ? 1 : color.a;
  const alpha = Math.round(baseAlpha * (extraOpacity === undefined ? 1 : extraOpacity) * 1000) / 1000;
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}

function gradientToCss(fill, nodeWidth, nodeHeight) {
  const handles = fill.gradientHandlePositions || [];
  const stops = fill.gradientStops || [];
  if (handles.length < 2 || stops.length === 0) return null;

  if (fill.type === 'GRADIENT_DIAMOND') {
    return null;
  }

  if (fill.type === 'GRADIENT_RADIAL') {
    const center = handles[0];
    const edge = handles[1];
    const rawRadiusX = Math.abs(edge.x - center.x) * nodeWidth;
    const rawRadiusY = Math.abs(edge.y - center.y) * nodeHeight;
    const radiusX = rawRadiusX > 0.5 ? rawRadiusX : Math.max(rawRadiusY, 0.5);
    const radiusY = rawRadiusY > 0.5 ? rawRadiusY : radiusX;
    if (radiusX < 0.5 && radiusY < 0.5) return null;
    const radialStops = stops
      .slice()
      .sort((left, right) => left.position - right.position)
      .map((stop) => colorToRgba(stop.color, fill.opacity) + ' ' + round2(stop.position * 100) + '%')
      .join(', ');
    const centerX = round2(center.x * 100);
    const centerY = round2(center.y * 100);
    if (fill.type === 'GRADIENT_DIAMOND') {
      return 'conic-gradient(from 45deg at ' + centerX + '% ' + centerY + '%, ' + radialStops + ')';
    }
    return 'radial-gradient(ellipse ' + round2(radiusX) + 'px ' + round2(radiusY) + 'px at ' + centerX + '% ' + centerY + '%, ' + radialStops + ')';
  }

  if (fill.type === 'GRADIENT_ANGULAR') {
    const center = handles[0];
    const edge = handles[1];
    const startAngle = round2((Math.atan2((edge.y - center.y) * nodeHeight, (edge.x - center.x) * nodeWidth) * 180) / Math.PI + 90);
    const angularStops = stops
      .slice()
      .sort((left, right) => left.position - right.position)
      .map((stop) => colorToRgba(stop.color, fill.opacity) + ' ' + round2(stop.position * 100) + '%')
      .join(', ');
    return 'conic-gradient(from ' + startAngle + 'deg at ' + round2(center.x * 100) + '% ' + round2(center.y * 100) + '%, ' + angularStops + ')';
  }

  const rawStart = handles[0];
  const rawEnd = handles[1];

  const rawDx = (rawEnd.x - rawStart.x) * nodeWidth;
  const rawDy = (rawEnd.y - rawStart.y) * nodeHeight;

  if (Math.abs(rawDx) < 0.001 && Math.abs(rawDy) < 0.001) return null;

  const isVertical = Math.abs(rawDx) < 0.001;

  const reversed = isVertical && rawStart.y > rawEnd.y;
  const start = reversed ? rawEnd : rawStart;
  const end = reversed ? rawStart : rawEnd;
  const effectiveStops = reversed ? stops.slice().reverse().map((stop) => ({ color: stop.color, position: 1 - stop.position })) : stops;

  const normalizedDx = (end.x - start.x) * nodeWidth;
  const normalizedDy = (end.y - start.y) * nodeHeight;
  const angleDeg = round2((Math.atan2(normalizedDx, -normalizedDy) * 180) / Math.PI);

  const buildStops = [];

  if (isVertical) {
    const startRatio = start.y;
    const endRatio = end.y;
    const spanRatio = endRatio - startRatio;

    if (spanRatio <= 0.0001) {
      return null;
    }

    if (startRatio > 0.001) {
      buildStops.push({ color: colorToRgba(effectiveStops[0].color, fill.opacity), position: 0 });
      buildStops.push({ color: colorToRgba(effectiveStops[0].color, fill.opacity), position: round2(startRatio * 100) });
    }

    for (const stop of effectiveStops) {
      const absoluteRatio = startRatio + stop.position * spanRatio;
      buildStops.push({
        color: colorToRgba(stop.color, fill.opacity),
        position: round2(absoluteRatio * 100)
      });
    }

    if (endRatio < 0.999) {
      buildStops.push({
        color: colorToRgba(effectiveStops[effectiveStops.length - 1].color, fill.opacity),
        position: 100
      });
    }
  } else {
    for (const stop of effectiveStops) {
      buildStops.push({
        color: colorToRgba(stop.color, fill.opacity),
        position: round2(stop.position * 100)
      });
    }
  }

  const deduped = [];
  for (const stop of buildStops) {
    const last = deduped[deduped.length - 1];
    if (last && Math.abs(last.position - stop.position) < 0.01) {
      if (last.color === stop.color) continue;
      deduped[deduped.length - 1] = stop;
      continue;
    }
    deduped.push(stop);
  }

  if (deduped.length === 0) return null;
  if (deduped[0].position > 0.001) {
    deduped.unshift({ color: deduped[0].color, position: 0 });
  }
  if (deduped[deduped.length - 1].position < 99.999) {
    deduped.push({ color: deduped[deduped.length - 1].color, position: 100 });
  }

  const stopText = deduped
    .map((stop) => stop.color + ' ' + stop.position + '%')
    .join(', ');

  return 'linear-gradient(' + angleDeg + 'deg, ' + stopText + ')';
}

function buildBackground(fills, nodeWidth, nodeHeight, nodeOpacity) {
  const layers = [];
  const visibleFills = (fills || []).filter((fill) => fill && fill.visible !== false);

  for (const fill of visibleFills) {
    if (fill.type === 'SOLID') {
      const alpha = (fill.color && fill.color.a !== undefined ? fill.color.a : 1) * (fill.opacity === undefined ? 1 : fill.opacity);
      layers.push({ kind: 'solid', value: colorToRgba(fill.color, fill.opacity), alpha });
      continue;
    }
    if (fill.type && String(fill.type).indexOf('GRADIENT') === 0) {
      const css = gradientToCss(fill, nodeWidth, nodeHeight);
      if (css) layers.push({ kind: 'gradient', value: css, alpha: 1 });
      continue;
    }
    if (fill.type === 'IMAGE') {
      layers.push({ kind: 'image', value: fill, alpha: 1 });
    }
  }

  return layers;
}

function buildBorderRadius(node) {
  const radii = node.rectangleCornerRadii;
  if (Array.isArray(radii) && radii.length === 4) {
    const [topLeft, topRight, bottomRight, bottomLeft] = radii;
    if (new Set(radii).size === 1) return round2(topLeft) + 'px';
    return [topLeft, topRight, bottomRight, bottomLeft].map(round2).join('px ') + 'px';
  }
  if (node.cornerRadius !== undefined && node.cornerRadius !== null && node.cornerRadius !== 0) {
    return round2(node.cornerRadius) + 'px';
  }
  return null;
}

function buildBorder(node) {
  const strokes = (node.strokes || []).filter((stroke) => stroke && stroke.visible !== false);
  if (strokes.length === 0) return null;
  const stroke = strokes[0];
  if (stroke.type !== 'SOLID') return null;

  const align = node.strokeAlign || 'INSIDE';
  const color = colorToRgba(stroke.color);
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;

  const individual = node.individualStrokeWeights;
  if (individual && typeof individual === 'object') {
    const sides = ['top', 'right', 'bottom', 'left'];
    const weights = sides.map((side) => {
      const value = individual[side];
      return typeof value === 'number' && value > 0 ? value : 0;
    });
    const positiveSides = weights.filter((weight) => weight > 0).length;
    if (positiveSides === 0) return null;

    if (positiveSides === 4 && weights.every((weight) => Math.abs(weight - weights[0]) < 0.01)) {
      const uniformWeight = weights[0];
      if (align === 'INSIDE' && hasChildren) {
        return { property: 'box-shadow', value: 'inset 0 0 0 ' + round2(uniformWeight) + 'px ' + color };
      }
      if (align === 'OUTSIDE') {
        return { property: 'outline', value: round2(uniformWeight) + 'px solid ' + color };
      }
      return { property: 'border', value: round2(uniformWeight) + 'px solid ' + color };
    }

    const declarations = {};
    for (let index = 0; index < sides.length; index += 1) {
      const weight = weights[index];
      const property = 'border-' + sides[index];
      declarations[property] = weight > 0 ? round2(weight) + 'px solid ' + color : 'none';
    }
    return { multiple: declarations };
  }

  const weight = node.strokeWeight === undefined ? 1 : node.strokeWeight;
  if (weight === 0) return null;
  if (align === 'OUTSIDE') {
    return { property: 'outline', value: round2(weight) + 'px solid ' + color };
  }
  if (align === 'INSIDE' && hasChildren) {
    return { property: 'box-shadow', value: 'inset 0 0 0 ' + round2(weight) + 'px ' + color };
  }
  return { property: 'border', value: round2(weight) + 'px solid ' + color };
}

function buildEffects(node) {
  const effects = (node.effects || []).filter((effect) => effect && effect.visible !== false);
  if (effects.length === 0) return {};
  const shadows = [];
  for (const effect of effects) {
    if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
      const inset = effect.type === 'INNER_SHADOW' ? 'inset ' : '';
      const offsetX = effect.offset ? round2(effect.offset.x) : 0;
      const offsetY = effect.offset ? round2(effect.offset.y) : 0;
      const blur = round2(effect.radius || 0);
      const spread = round2(effect.spread || 0);
      shadows.push(inset + offsetX + 'px ' + offsetY + 'px ' + blur + 'px ' + spread + 'px ' + colorToRgba(effect.color));
    }
  }
  return shadows.length > 0 ? { 'box-shadow': shadows.join(', ') } : {};
}

function buildLayout(node) {
  const style = {};
  const mode = node.layoutMode;
  if (!mode || mode === 'NONE') return style;

  style.display = 'flex';
  style['flex-direction'] = mode === 'HORIZONTAL' ? 'row' : 'column';

  const justifyMap = { MIN: 'flex-start', CENTER: 'center', MAX: 'flex-end', SPACE_BETWEEN: 'space-between' };
  const alignMap = { MIN: 'flex-start', CENTER: 'center', MAX: 'flex-end', BASELINE: 'baseline' };

  if (justifyMap[node.primaryAxisAlignItems]) {
    style['justify-content'] = justifyMap[node.primaryAxisAlignItems];
  }
  if (alignMap[node.counterAxisAlignItems]) {
    style['align-items'] = alignMap[node.counterAxisAlignItems];
  }
  if (node.layoutWrap === 'WRAP') {
    style['flex-wrap'] = 'wrap';
  }

  const paddingTop = node.paddingTop || 0;
  const paddingRight = node.paddingRight || 0;
  const paddingBottom = node.paddingBottom || 0;
  const paddingLeft = node.paddingLeft || 0;
  if (paddingTop || paddingRight || paddingBottom || paddingLeft) {
    if (paddingTop === paddingBottom && paddingLeft === paddingRight) {
      style.padding = round2(paddingTop) + 'px ' + round2(paddingRight) + 'px';
    } else {
      style.padding = [paddingTop, paddingRight, paddingBottom, paddingLeft].map(round2).join('px ') + 'px';
    }
  }

  if (node.itemSpacing !== undefined && node.itemSpacing !== null && node.itemSpacing > 0) {
    style.gap = round2(node.itemSpacing) + 'px';
  }

  return style;
}

function genericFontFamilyOf(fontFamily) {
  const name = String(fontFamily || '');
  if (/mono|code|consol|menlo|courier/i.test(name)) return 'monospace';
  if (/serif|song|sung|ming|kai|times|georgia/i.test(name)) return 'serif';
  if (/script|hand|comic|cursive/i.test(name)) return 'cursive';
  return 'sans-serif';
}

function buildTextStyle(node) {
  const style = {};
  const textStyle = node.style || {};

  if (textStyle.fontFamily) {
    const declaredFamily = String(textStyle.fontFamily).replace(/"/g, '');
    const fallbackFamily = genericFontFamilyOf(declaredFamily);
    style['font-family'] = "'" + declaredFamily + "', " + fallbackFamily;
  }
  if (textStyle.fontSize !== undefined) {
    style['font-size'] = round2(textStyle.fontSize) + 'px';
  }
  if (textStyle.fontWeight !== undefined) {
    style['font-weight'] = String(textStyle.fontWeight);
  }

  const lineHeightPx = textStyle.lineHeightPx;
  const fontSize = textStyle.fontSize;
  if (lineHeightPx !== undefined && lineHeightPx !== null) {
    style['line-height'] = round2(lineHeightPx) + 'px';
  } else if (fontSize) {
    style['line-height'] = 'normal';
  }

  if (textStyle.letterSpacing !== undefined && textStyle.letterSpacing !== 0) {
    style['letter-spacing'] = round2(textStyle.letterSpacing) + 'px';
  }

  const alignMap = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFIED: 'justify' };
  if (alignMap[textStyle.textAlignHorizontal]) {
    style['text-align'] = alignMap[textStyle.textAlignHorizontal];
  }

  if (textStyle.textTruncation === 'ENDING' || (textStyle.maxLines && textStyle.maxLines > 0)) {
    style.overflow = 'hidden';
    style['text-overflow'] = 'ellipsis';
    style['white-space'] = 'nowrap';
  } else if (textStyle.textAutoResize === 'WIDTH_AND_HEIGHT') {
    style['white-space'] = 'nowrap';
  } else if (textStyle.textAutoResize === 'HEIGHT') {
    const textBox = node.absoluteBoundingBox || {};
    const boxHeight = textBox.height || 0;
    const lineHeight = textStyle.lineHeightPx || (textStyle.fontSize ? textStyle.fontSize * 1.4 : 0);
    const isSingleLine = lineHeight > 0 && boxHeight > 0 && boxHeight <= lineHeight * 1.5;
    style['white-space'] = isSingleLine ? 'nowrap' : 'pre-wrap';
  }

  return style;
}

function styleToAttribute(styleObject) {
  const parts = [];
  for (const [key, value] of Object.entries(styleObject)) {
    if (value === null || value === undefined || value === '') continue;
    const safeValue = String(value).replace(/"/g, "'");
    parts.push(key + ': ' + safeValue);
  }
  return parts.join('; ');
}

const absoluteNodeIds = new Set();

function markAutoLayoutChildren(node) {
  if (!node) return;
  const mode = node.layoutMode;
  if (mode && mode !== 'NONE' && Array.isArray(node.children)) {
    for (const child of node.children) {
      if (child.layoutPositioning === 'ABSOLUTE') continue;
      if (child.constraints && child.constraints.horizontal === 'MAX') continue;
      absoluteNodeIds.add(child.id);
    }
  }
  if (Array.isArray(node.children)) {
    node.children.forEach(markAutoLayoutChildren);
  }
}

markAutoLayoutChildren(design);

function isHidden(node, ancestors) {
  if (node.visible === false) return true;
  return ancestors.some((ancestor) => ancestor.visible === false);
}

function buildMaskImage(maskNode, targetBox) {
  if (!maskNode) return null;
  const maskBox = maskNode.absoluteBoundingBox || {};
  const maskWidth = maskBox.width || 0;
  const maskHeight = maskBox.height || 0;
  if (maskWidth < 1 || maskHeight < 1) return null;

  const offsetX = round2((maskBox.x || 0) - (targetBox.x || 0));
  const offsetY = round2((maskBox.y || 0) - (targetBox.y || 0));

  const gradientFill = (maskNode.fills || []).find((fill) => fill && fill.visible !== false && fill.type && String(fill.type).indexOf('GRADIENT') === 0);
  let imageValue = null;
  if (gradientFill) {
    const handles = gradientFill.gradientHandlePositions || [];
    const stops = gradientFill.gradientStops || [];
    if (handles.length >= 2 && stops.length > 0) {
      const start = handles[0];
      const end = handles[1];
      const deltaX = (end.x - start.x) * maskWidth;
      const deltaY = (end.y - start.y) * maskHeight;
      const angleDegrees = round2((Math.atan2(deltaX, -deltaY) * 180) / Math.PI) + 180;
      const fillOpacity = gradientFill.opacity === undefined ? 1 : gradientFill.opacity;
      const stopText = stops
        .slice()
        .sort((left, right) => left.position - right.position)
        .map((stop) => {
          const alpha = stop.color && stop.color.a !== undefined ? stop.color.a : 1;
          const opacity = fillOpacity * alpha;
          return 'rgba(0, 0, 0, ' + Math.round(opacity * 1000) / 1000 + ') ' + round2(stop.position * 100) + '%';
        })
        .join(', ');
      imageValue = 'linear-gradient(' + angleDegrees + 'deg, ' + stopText + ')';
    }
  }

  if (!imageValue) {
    const solidFill = (maskNode.fills || []).find((fill) => fill && fill.visible !== false && fill.type === 'SOLID');
    if (solidFill && solidFill.color) {
      const alpha = solidFill.color.a === undefined ? 1 : solidFill.color.a;
      imageValue = 'linear-gradient(rgba(0, 0, 0, ' + alpha + '), rgba(0, 0, 0, ' + alpha + '))';
    }
  }

  if (!imageValue) return null;

  return {
    image: imageValue,
    position: offsetX + 'px ' + offsetY + 'px',
    size: round2(maskWidth) + 'px ' + round2(maskHeight) + 'px',
    repeat: 'no-repeat'
  };
}

function applyMaskStyle(style, maskSpec) {
  if (!maskSpec) return;
  style['-webkit-mask-image'] = maskSpec.image;
  style['mask-image'] = maskSpec.image;
  style['-webkit-mask-position'] = maskSpec.position;
  style['mask-position'] = maskSpec.position;
  style['-webkit-mask-size'] = maskSpec.size;
  style['mask-size'] = maskSpec.size;
  style['-webkit-mask-repeat'] = maskSpec.repeat;
  style['mask-repeat'] = maskSpec.repeat;
}

function renderNode(node, ancestors, depth, isRoot, activeMask) {
  if (!node) return '';
  if (isHidden(node, ancestors)) return '';

  const box = node.absoluteBoundingBox || {};
  const width = round2(box.width || 0);
  const height = round2(box.height || 0);

  if (node.isMask === true) {
    const maskStyle = {
      position: 'absolute',
      left: '0px',
      top: '0px',
      width: width + 'px',
      height: height + 'px',
      visibility: 'hidden',
      'pointer-events': 'none'
    };
    const maskRadius = buildBorderRadius(node);
    if (maskRadius) maskStyle['border-radius'] = maskRadius;
    const maskAlpha = (node.fills || []).find((fill) => fill && fill.type && String(fill.type).indexOf('GRADIENT') === 0);
    const maskNote = maskAlpha
      ? 'mask-type:' + (node.maskType || 'ALPHA') + ';mask-source:gradient'
      : 'mask-type:' + (node.maskType || 'ALPHA') + ';mask-source:solid';
    return '<div data-id="' + escapeHtml(node.id) + '" data-mask="' + escapeHtml(maskNote) + '" style="' + styleToAttribute(maskStyle) + '"></div>';
  }

  const parent = ancestors[ancestors.length - 1];
  const parentMode = parent && parent.layoutMode;
  const inFlexFlow = parentMode && parentMode !== 'NONE' && absoluteNodeIds.has(node.id);

  const style = {};
  const fills = node.fills || [];

  if (activeMask) {
    applyMaskStyle(style, buildMaskImage(activeMask, box));
  }

  const isImageFillNode = fills.some((fill) => fill && fill.visible !== false && (fill.type === 'IMAGE' || fill.type === 'GRADIENT_DIAMOND'));
  const vectorTypes = ['VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'REGULAR_POLYGON', 'STAR', 'POLYGON', 'LINE'];
  const isVector = vectorTypes.indexOf(node.type) >= 0;
  const booleanOperandTypes = ['BOOLEAN_OPERATION'];
  const isBooleanOperation = booleanOperandTypes.indexOf(node.type) >= 0;
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  const hasRenderableChildren = hasChildren && !isBooleanOperation;

  const visibleFills = fills.filter((fill) => fill && fill.visible !== false);
  const visibleStrokes = (node.strokes || []).filter((stroke) => stroke && stroke.visible !== false);
  const hasAnyPaint = visibleFills.length > 0 || visibleStrokes.length > 0;
  const isThinLine = node.type === 'LINE' && visibleStrokes.length > 0;
  const tooSmallToRender = isThinLine ? false : (width < 3 || height < 3);
  const vectorHasPaint = isVector && hasAnyPaint && !tooSmallToRender;

  if (isImageFillNode && !hasChildren) {
    const fileName = assetFileName(node.id, 'png');
    if (isRoot) {
      style.position = 'relative';
    } else if (inFlexFlow) {
      style.position = 'relative';
      style['flex-shrink'] = '0';
    } else {
      const parentBox = parent ? parent.absoluteBoundingBox : null;
      const originX = parentBox ? parentBox.x : rootBox.x;
      const originY = parentBox ? parentBox.y : rootBox.y;
      style.position = 'absolute';
      style.left = round2(box.x - originX) + 'px';
      style.top = round2(box.y - originY) + 'px';
    }
    style.width = width + 'px';
    style.height = height + 'px';
    const radius = buildBorderRadius(node);
    if (radius) style['border-radius'] = radius;
    if (node.opacity !== undefined && node.opacity !== 1) style.opacity = String(node.opacity);
    return '<img data-id="' + escapeHtml(node.id) + '" style="' + styleToAttribute(style) + '" src="assets/' + escapeHtml(fileName) + '">';
  }

  if (isThinLine && !hasRenderableChildren) {
    const stroke = visibleStrokes[0];
    const strokeWeight = node.strokeWeight === undefined ? 1 : node.strokeWeight;
    const strokeColor = colorToRgba(stroke.color);
    if (isRoot) {
      style.position = 'relative';
    } else if (inFlexFlow) {
      style.position = 'relative';
      style['flex-shrink'] = '0';
    } else {
      const parentBox = parent ? parent.absoluteBoundingBox : null;
      const originX = parentBox ? parentBox.x : rootBox.x;
      const originY = parentBox ? parentBox.y : rootBox.y;
      style.position = 'absolute';
      style.left = round2(box.x - originX) + 'px';
      style.top = round2(box.y - originY) + 'px';
    }
    const isHorizontalLine = width >= height;
    if (isHorizontalLine) {
      style.width = width + 'px';
      style.height = '0px';
      style['border-top'] = round2(strokeWeight) + 'px solid ' + strokeColor;
    } else {
      style.width = '0px';
      style.height = height + 'px';
      style['border-left'] = round2(strokeWeight) + 'px solid ' + strokeColor;
    }
    if (node.opacity !== undefined && node.opacity !== 1) style.opacity = String(node.opacity);
    return '<div data-id="' + escapeHtml(node.id) + '" style="' + styleToAttribute(style) + '"></div>';
  }

  if (isVector && !hasRenderableChildren && !isImageFillNode && !vectorHasPaint) {
    const placeholderStyle = { position: 'absolute', left: '0px', top: '0px', width: width + 'px', height: height + 'px', visibility: 'hidden', 'pointer-events': 'none' };
    if (isRoot) {
      placeholderStyle.position = 'relative';
      placeholderStyle.left = '0px';
      placeholderStyle.top = '0px';
    } else if (inFlexFlow) {
      placeholderStyle.position = 'relative';
      placeholderStyle.left = '0px';
      placeholderStyle.top = '0px';
    } else {
      const parentBox = parent ? parent.absoluteBoundingBox : null;
      const originX = parentBox ? parentBox.x : rootBox.x;
      const originY = parentBox ? parentBox.y : rootBox.y;
      placeholderStyle.left = round2(box.x - originX) + 'px';
      placeholderStyle.top = round2(box.y - originY) + 'px';
    }
    return '<div data-id="' + escapeHtml(node.id) + '" data-empty-vector="true" style="' + styleToAttribute(placeholderStyle) + '"></div>';
  }

  if (isVector && !hasRenderableChildren && !isImageFillNode) {
    const fileName = assetFileName(node.id, 'png');
    if (isRoot) {
      style.position = 'relative';
    } else if (inFlexFlow) {
      style.position = 'relative';
      style['flex-shrink'] = '0';
    } else {
      const parentBox = parent ? parent.absoluteBoundingBox : null;
      const originX = parentBox ? parentBox.x : rootBox.x;
      const originY = parentBox ? parentBox.y : rootBox.y;
      style.position = 'absolute';
      style.left = round2(box.x - originX) + 'px';
      style.top = round2(box.y - originY) + 'px';
    }
    style.width = width + 'px';
    style.height = height + 'px';
    return '<img data-id="' + escapeHtml(node.id) + '" style="' + styleToAttribute(style) + '" src="assets/' + escapeHtml(fileName) + '">';
  }

  if (isRoot) {
    style.position = 'relative';
  } else if (inFlexFlow) {
    style.position = 'relative';
    style['flex-shrink'] = '0';
    if (node.layoutGrow === 1) {
      style.flex = '1 1 0';
      delete style.width;
    }
  } else {
    const parentBox = parent ? parent.absoluteBoundingBox : null;
    const originX = parentBox ? parentBox.x : rootBox.x;
    const originY = parentBox ? parentBox.y : rootBox.y;
    style.position = 'absolute';
    style.left = round2(box.x - originX) + 'px';
    style.top = round2(box.y - originY) + 'px';
  }

  style.width = width + 'px';
  style.height = height + 'px';

  if (node.clipsContent === true) {
    style.overflow = 'hidden';
  }

  const radius = buildBorderRadius(node);
  if (radius) style['border-radius'] = radius;

  const backgroundLayers = buildBackground(fills, width, height, node.opacity);
  const solidLayer = backgroundLayers.filter((layer) => layer.kind === 'solid').pop();
  const gradientLayer = backgroundLayers.filter((layer) => layer.kind === 'gradient').pop();

  if (node.type === 'TEXT') {
    if (gradientLayer) {
      style.background = gradientLayer.value;
      style['-webkit-background-clip'] = 'text';
      style['background-clip'] = 'text';
      style['-webkit-text-fill-color'] = 'transparent';
    } else if (solidLayer) {
      style.color = solidLayer.value;
    }
  } else if (gradientLayer) {
    style.background = gradientLayer.value;
    if (solidLayer) style['background-color'] = solidLayer.value;
  } else if (solidLayer) {
    style.background = solidLayer.value;
  }

  const border = buildBorder(node);
  if (border) {
    if (border.multiple) {
      Object.assign(style, border.multiple);
    } else {
      style[border.property] = border.value;
    }
  }

  Object.assign(style, buildEffects(node));
  Object.assign(style, buildLayout(node));

  if (node.opacity !== undefined && node.opacity !== 1) {
    style.opacity = String(round2(node.opacity));
  }

  if (node.type === 'TEXT') {
    Object.assign(style, buildTextStyle(node));
  }

  let childHtml = '';
  if (hasChildren) {
    let pendingMask = null;
    for (const child of node.children) {
      childHtml += renderNode(child, ancestors.concat([node]), depth + 1, false, pendingMask);
      if (child && child.isMask === true) pendingMask = child;
    }
  }

  if (node.type === 'TEXT') {
    return '<div data-id="' + escapeHtml(node.id) + '" style="' + styleToAttribute(style) + '">' + escapeHtml(node.characters || '') + '</div>';
  }

  return '<div data-id="' + escapeHtml(node.id) + '" style="' + styleToAttribute(style) + '">' + childHtml + '</div>';
}

const bodyHtml = renderNode(design, [], 0, true);

function collectInteractiveNodes(root) {
  const buttons = [];
  const tabs = [];
  const cards = [];

  function classify(node, parent) {
    const box = node.absoluteBoundingBox || {};
    const width = box.width || 0;
    const height = box.height || 0;
    if (width < 3 || height < 3) return null;

    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    if (!hasChildren) return null;

    const solidFill = (node.fills || []).find((fill) => fill && fill.type === 'SOLID' && fill.visible !== false);
    const hasRadius = Boolean(node.cornerRadius) || (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.some((value) => value > 0));
    const hasTextChild = node.children.some((child) => child.type === 'TEXT' && child.visible !== false);
    const aspectRatio = height > 0 ? width / height : 0;

    if (solidFill && hasRadius && hasTextChild) {
      const isTagSized = width < 40 || height < 20;
      if (isTagSized) return null;

      const hasSameSizeSiblings = Boolean(
        parent &&
        Array.isArray(parent.children) &&
        parent.children.filter((sibling) => {
          if (!sibling || sibling.visible === false || sibling.id === node.id) return false;
          const siblingBox = sibling.absoluteBoundingBox || {};
          return Math.abs((siblingBox.width || 0) - width) <= 2 && Math.abs((siblingBox.height || 0) - height) <= 2;
        }).length > 0
      );
      const parentIsHorizontal = Boolean(parent && parent.layoutMode === 'HORIZONTAL');
      const isTab = aspectRatio > 3 && height <= 48 && hasSameSizeSiblings && parentIsHorizontal;

      if (isTab) return { kind: 'tab', width, height, radius: node.cornerRadius || 0 };

      const visibleChildren = node.children.filter((child) => child && child.visible !== false);
      const textChildren = visibleChildren.filter((child) => child.type === 'TEXT');
      const hasSingleTextOnly = visibleChildren.length === 1 && textChildren.length === 1;
      const isButtonShaped = height <= 56 || (hasSingleTextOnly && aspectRatio > 2.5 && height <= 96);

      if (isButtonShaped) return { kind: 'button', width, height, radius: node.cornerRadius || 0 };
      return { kind: 'card', width, height, radius: node.cornerRadius || 0 };
    }
    if (hasTextChild && (solidFill || node.clipsContent === true)) {
      return { kind: 'card', width, height, radius: node.cornerRadius || 0 };
    }
    return null;
  }

  (function walk(node, ancestors, ancestorInteractive) {
    if (!node || isHidden(node, ancestors)) return;
    const parent = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
    const selfClass = classify(node, parent);
    if (selfClass) {
      const record = {
        id: node.id,
        width: selfClass.width,
        height: selfClass.height,
        radius: selfClass.radius,
        nestedInside: ancestorInteractive ? ancestorInteractive.id : null
      };
      if (selfClass.kind === 'tab') tabs.push(record);
      else if (selfClass.kind === 'button') buttons.push(record);
      else cards.push(record);
    }
    const nextAncestor = selfClass ? { id: node.id, kind: selfClass.kind } : ancestorInteractive;
    if (Array.isArray(node.children)) {
      node.children.forEach((child) => walk(child, ancestors.concat([node]), nextAncestor));
    }
  })(root, [], null);

  return { buttons, tabs, cards, interactive: [...buttons, ...tabs, ...cards] };
}

const interactiveGroups = collectInteractiveNodes(design);

function collectMotionScenarios(root) {
  const images = [];
  const skeletons = [];
  const overlays = [];
  const listItems = [];

  (function walk(node, ancestors) {
    if (!node || isHidden(node, ancestors)) return;
    const box = node.absoluteBoundingBox || {};
    const width = box.width || 0;
    const height = box.height || 0;
    if (width < 3 || height < 3) return;

    const name = String(node.name || '').toLowerCase();
    const fills = (node.fills || []).filter((fill) => fill && fill.visible !== false);

    const hasImageFill = fills.some((fill) => fill.type === 'IMAGE');
    if (hasImageFill) images.push({ id: node.id });

    const explicitlyNamedSkeleton = /skeleton|骨架/.test(name);
    if (explicitlyNamedSkeleton) {
      skeletons.push({ id: node.id, reason: 'named' });
    }

    const isLargeArea = width > 300 && height > 500;
    const hasDarkOverlay = fills.some((fill) => {
      if (fill.type !== 'SOLID' || !fill.color) return false;
      const alpha = fill.color.a === undefined ? 1 : fill.color.a;
      return fill.color.r < 0.2 && alpha < 0.8;
    });
    const hasMaskChild = Array.isArray(node.children) && node.children.some((child) => child.isMask === true);
    const namedOverlay = /遮罩|overlay|弹层|modal|dialog|popup/.test(name);
    const isOverlay = !hasMaskChild && (namedOverlay || (isLargeArea && hasDarkOverlay));
    if (isOverlay) {
      overlays.push({ id: node.id, width, height });
    }

    const isStatusBarArea = /status ?bar|状态栏/.test(String(ancestors.map((item) => item.name).join(' ')).toLowerCase());
    const namedListItem = /(^|[\s_-])(item|list-item|listitem|row)([\s_-]|$)/.test(name);
    if (namedListItem && !isStatusBarArea && width >= 100 && height >= 24 && Array.isArray(node.children) && node.children.length > 0) {
      listItems.push({ id: node.id });
    }

    if (Array.isArray(node.children)) {
      node.children.forEach((child) => walk(child, ancestors.concat([node])));
    }
  })(root, []);

  return { images, skeletons, overlays, listItems };
}

const motionScenarios = collectMotionScenarios(design);

const motionCss = [
  '@keyframes figma-enter-fade {',
  '  from { opacity: 0; transform: translateY(8px); }',
  '  to { opacity: 1; transform: translateY(0); }',
  '}',
  '@keyframes figma-press-feedback {',
  '  0% { transform: scale(1); }',
  '  50% { transform: scale(0.97); }',
  '  100% { transform: scale(1); }',
  '}',
  '@keyframes figma-image-reveal {',
  '  from { opacity: 0; }',
  '  to { opacity: 1; }',
  '}',
  '@keyframes figma-skeleton-fade {',
  '  from { opacity: 1; }',
  '  to { opacity: 0; }',
  '}',
  '@keyframes figma-overlay-in {',
  '  from { opacity: 0; transform: translateY(16px); }',
  '  to { opacity: 1; transform: translateY(0); }',
  '}'
].join('\n');

const motionRules = [];
motionRules.push('[data-id="' + design.id + '"] { animation: figma-enter-fade 220ms ease-out both; }');
for (const item of interactiveGroups.buttons) {
  motionRules.push('[data-id="' + item.id + '"] { transition: transform 100ms ease, opacity 100ms ease; }');
  if (!item.nestedInside) {
    motionRules.push('[data-id="' + item.id + '"]:active { animation: figma-press-feedback 120ms ease; }');
  }
}
for (const item of interactiveGroups.tabs) {
  motionRules.push('[data-id="' + item.id + '"] { transition: transform 200ms ease-out, opacity 200ms ease-out; }');
}
for (const item of interactiveGroups.cards) {
  motionRules.push('[data-id="' + item.id + '"] { transition: transform 200ms ease-out, opacity 200ms ease-out; }');
}
for (const item of motionScenarios.images) {
  motionRules.push('[data-id="' + item.id + '"] { animation: figma-image-reveal 220ms ease; }');
}
for (const item of motionScenarios.skeletons) {
  motionRules.push('[data-id="' + item.id + '"] { animation: figma-skeleton-fade 180ms ease forwards; }');
}
for (const item of motionScenarios.overlays) {
  motionRules.push('[data-id="' + item.id + '"] { animation: figma-overlay-in 240ms ease-out both; }');
}
for (const item of motionScenarios.listItems) {
  motionRules.push('[data-id="' + item.id + '"] { transition: transform 200ms ease, opacity 200ms ease; }');
}

const nestedInteractiveCount = interactiveGroups.interactive.filter((item) => item.nestedInside).length;

const html = [
  '<!DOCTYPE html>',
  '<html lang="zh-CN">',
  '<head>',
  '<meta charset="UTF-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  '<title>' + escapeHtml(design.name || 'Figma Frame') + '</title>',
  '<style>',
  '* { box-sizing: border-box; margin: 0; padding: 0; }',
  'body { background: #f0f0f0; }',
  'img { display: block; }',
  motionCss,
  motionRules.join('\n'),
  '</style>',
  '</head>',
  '<body>',
  bodyHtml,
  '</body>',
  '</html>'
].join('\n');

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, html, 'utf8');

const outputAssets = assetDirectory || path.join(path.dirname(outputPath), 'assets');
fs.mkdirSync(outputAssets, { recursive: true });

const assetRequests = [];
(function collectAssets(node, ancestors) {
  if (!node || isHidden(node, ancestors)) return;
  const hasChildren = Array.isArray(node.children) && node.children.length > 0;
  const isBooleanOperation = node.type === 'BOOLEAN_OPERATION';
  const hasRenderableChildren = hasChildren && !isBooleanOperation;
  const fills = node.fills || [];
  const isImageFillNode = fills.some((fill) => fill && fill.visible !== false && (fill.type === 'IMAGE' || fill.type === 'GRADIENT_DIAMOND'));
  const vectorTypes = ['VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'REGULAR_POLYGON', 'STAR', 'POLYGON', 'LINE'];
  const isVector = vectorTypes.indexOf(node.type) >= 0;
  const box = node.absoluteBoundingBox || {};
  const nodeWidth = box.width || 0;
  const nodeHeight = box.height || 0;
  const visibleFills = fills.filter((fill) => fill && fill.visible !== false);
  const visibleStrokes = (node.strokes || []).filter((stroke) => stroke && stroke.visible !== false);
  const hasAnyPaint = visibleFills.length > 0 || visibleStrokes.length > 0;
  const isThinLine = node.type === 'LINE' && visibleStrokes.length > 0;
  const tooSmallToRender = isThinLine ? false : (nodeWidth < 3 || nodeHeight < 3);

  if (isThinLine && !hasRenderableChildren) {
    return;
  }
  if (isImageFillNode && !hasRenderableChildren) {
    assetRequests.push({ id: node.id, fileName: assetFileName(node.id, 'png') });
    return;
  }
  if (isVector && !hasRenderableChildren && hasAnyPaint && !tooSmallToRender) {
    assetRequests.push({ id: node.id, fileName: assetFileName(node.id, 'png') });
    return;
  }
  if (hasRenderableChildren) {
    node.children.forEach((child) => collectAssets(child, ancestors.concat([node])));
  }
})(design, []);

fs.writeFileSync(
  path.join(outputAssets, 'asset-requests.json'),
  JSON.stringify(assetRequests, null, 1),
  'utf8'
);

const decisionsPath = path.join(path.dirname(outputPath), 'decisions.md');
const decisionsLines = [];
decisionsLines.push('# decisions.md · 动效判定');
decisionsLines.push('');
decisionsLines.push('> 本文件由 `render-figma-html.mjs` 按 R-6.5 的三问推断生成。');
decisionsLines.push('');
decisionsLines.push('## 已实现的动效');
decisionsLines.push('');
decisionsLines.push('| 动效 | 触发条件 | 依据（交互语义） | 实现方式 |');
decisionsLines.push('|---|---|---|---|');
decisionsLines.push('| 页面进入内容淡入 | 页面首次渲染 | 用户从列表进入详情，需要位置感（R-6.5 ②） | `animation: figma-enter-fade 220ms ease-out` |');
if (interactiveGroups.buttons.length > 0) {
  decisionsLines.push('| 按钮按下反馈 | 触摸按下 | 提示完成：操作已被接受（R-6.5 ③） | `animation: figma-press-feedback 120ms ease`（' + interactiveGroups.buttons.length + ' 个按钮） |');
}
if (interactiveGroups.tabs.length > 0) {
  decisionsLines.push('| Tab 切换过渡 | 点击 Tab | 提示关系：从哪个 Tab 来（R-6.5 ③） | `transition: transform/opacity 200ms ease-out`（' + interactiveGroups.tabs.length + ' 个 Tab） |');
}
if (interactiveGroups.cards.length > 0) {
  decisionsLines.push('| 卡片状态过渡 | 点击或状态变化 | 提示关系：状态切换不跳变（R-6.5 ②） | `transition: transform/opacity 200ms ease-out`（' + interactiveGroups.cards.length + ' 个卡片） |');
}
if (motionScenarios.images.length > 0) {
  decisionsLines.push('| 图片加载淡入 | 图片加载完成 | 占位到图片的切换需要过渡，避免闪烁（R-6.6） | `animation: figma-image-reveal 220ms ease`（' + motionScenarios.images.length + ' 处） |');
}
if (motionScenarios.skeletons.length > 0) {
  decisionsLines.push('| 骨架屏淡出 | 内容加载完成 | 骨架到内容需要过渡，避免跳变（R-6.6） | `animation: figma-skeleton-fade 180ms ease forwards`（' + motionScenarios.skeletons.length + ' 处） |');
}
if (motionScenarios.overlays.length > 0) {
  decisionsLines.push('| 弹层滑入 | 弹层出现 | 提示关系：从底部进入（R-6.6） | `animation: figma-overlay-in 240ms ease-out`（' + motionScenarios.overlays.length + ' 处） |');
}
if (motionScenarios.listItems.length > 0) {
  decisionsLines.push('| 列表项状态过渡 | 列表项增删或状态变化 | 高度与透明度过渡，避免突变（R-6.6） | `transition: transform/opacity 200ms ease`（' + motionScenarios.listItems.length + ' 项） |');
}
decisionsLines.push('');
decisionsLines.push('## 判定不加的动效');
decisionsLines.push('');
decisionsLines.push('| 动效 | 不加的依据 |');
decisionsLines.push('|---|---|');
if (nestedInteractiveCount > 0) {
  decisionsLines.push('| 嵌套按钮的按压反馈 | ' + nestedInteractiveCount + ' 个可点击元素嵌套在另一可点击元素内，父级已承载按压反馈，子级再加会叠加两次缩放（R-6.8） |');
}
decisionsLines.push('| 弹层弹性回弹 | 去掉后用户仍能理解「弹层出现了」，不误解发生了什么（R-6.8） |');
decisionsLines.push('| 列表滚动视差 | 设计稿未要求，去掉不影响理解（R-6.8） |');
decisionsLines.push('| 数字滚动计数 | 金额变化只需显示最终值，滚动会拖慢阅读（R-6.8） |');
decisionsLines.push('| 页面切换转场 | 静态还原无路由层，转场属于框架职责（R-6.8） |');
decisionsLines.push('| 下拉刷新跟随手势 | 静态还原无手势层，设计稿不含手势状态（R-6.8） |');
decisionsLines.push('| 上拉加载提示淡入 | 静态还原无分页层，设计稿不含加载状态（R-6.8） |');
decisionsLines.push('');

fs.writeFileSync(decisionsPath, decisionsLines.join('\n'), 'utf8');

const stats = {
  htmlBytes: html.length,
  assetRequests: assetRequests.length,
  autoLayoutChildren: absoluteNodeIds.size,
  interactiveButtons: interactiveGroups.buttons.length,
  interactiveTabs: interactiveGroups.tabs.length,
  interactiveCards: interactiveGroups.cards.length,
  nestedInteractive: nestedInteractiveCount,
  motionImages: motionScenarios.images.length,
  motionSkeletons: motionScenarios.skeletons.length,
  motionOverlays: motionScenarios.overlays.length,
  motionListItems: motionScenarios.listItems.length
};

console.log(JSON.stringify(stats, null, 1));
