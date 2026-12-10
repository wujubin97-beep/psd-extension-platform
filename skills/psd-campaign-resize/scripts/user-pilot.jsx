(function () {
    var config = pilotJob;
    var source, output, logo;
    var oldUnits = app.preferences.rulerUnits, oldDialogs = app.displayDialogs;
    var oldCompatibility = app.preferences.maximizeCompatibility;
    var previous = app.documents.length ? app.activeDocument : null;

    function px(value) { return UnitValue(value, 'px'); }
    function bounds(layer) {
        var b = layer.bounds;
        return [b[0].as('px'), b[1].as('px'), b[2].as('px'), b[3].as('px')];
    }
    function json(value) {
        if (value === null) return 'null';
        if (typeof value === 'string') {
            return '"' + value.replace(/["\\\x00-\x1f\u2028\u2029]/g, function (character) {
                return '\\u' + ('0000' + character.charCodeAt(0).toString(16)).slice(-4);
            }) + '"';
        }
        if (typeof value !== 'object') return String(value);
        var parts = [];
        if (value instanceof Array) {
            for (var i=0; i<value.length; i++) parts.push(json(value[i]));
            return '[' + parts.join(',') + ']';
        }
        for (var key in value) if (value.hasOwnProperty(key)) parts.push(json(key) + ':' + json(value[key]));
        return '{' + parts.join(',') + '}';
    }
    function write(path, data, mode) {
        var file = File(path);
        file.encoding = 'UTF-8';
        if (!file.open(mode)) throw Error('无法写入试点工作文件。');
        try { file.write(data); } finally { file.close(); }
    }
    function inspectLayers(group, parent, shown, rows) {
        for (var i=0; i<group.layers.length; i++) {
            if (rows.length >= 400 || parent.length >= 20) throw Error('PSD 的图层数量或深度超出试点范围。');
            var layer = group.layers[i], isGroup = layer.typename === 'LayerSet';
            var path = parent.concat([i]), visible = shown && layer.visible;
            var kind = 'group';
            if (!isGroup) kind = layer.kind === LayerKind.TEXT ? 'text' : String(layer.kind);
            var entry = {id: rows.length+1, path:path, name:layer.name.slice(0,120),
                         visible:visible, kind:kind, bounds:bounds(layer)};
            if (kind === 'text') {
                var textItem = layer.textItem;
                entry.text = textItem ? String(textItem.contents || '') : '';
                if (entry.text.length > 500) throw Error('图层文案超出试点分析长度。');
            }
            rows.push(entry);
            if (isGroup) inspectLayers(layer, path, visible, rows);
        }
    }
    function layerAt(root, path) {
        var current = root;
        for (var i=0; i<path.length; i++) {
            if (!current.layers || path[i] >= current.layers.length) throw Error('批准的图层引用已失效。');
            current = current.layers[path[i]];
        }
        return current;
    }
    function savePreview(path, canvas) {
        var preview = source.duplicate('试点原稿预览', true);
        try {
            if (Math.max(canvas[0],canvas[1])>1400) {
                if (canvas[0]>=canvas[1]) preview.resizeImage(px(1400));
                else preview.resizeImage(undefined,px(1400));
            }
            preview.saveAs(File(path),new PNGSaveOptions(),true,Extension.LOWERCASE);
        } finally { preview.close(SaveOptions.DONOTSAVECHANGES); }
        app.activeDocument = source;
    }
    function inspect() {
        var rows = [];
        inspectLayers(source, [], true, rows);
        var meta = {canvas:[source.width.as('px'),source.height.as('px')], layers:rows,
                    hiddenPreviews:[], offerAlternates:[]};
        savePreview(config.preview,meta.canvas);
        if (config.standard) {
            write(config.manifest,json(meta),'w');
            return;
        }
        for (var i=0; i<rows.length && meta.hiddenPreviews.length<3; i++) {
            var row = rows[i], b = row.bounds, w = b[2]-b[0], h = b[3]-b[1];
            if (!row.visible || row.path.length!==1 || row.kind==='text' ||
                h<10 || w<1.6*h || w>.65*meta.canvas[0] || h>.24*meta.canvas[1]) continue;
            var candidate = layerAt(source,row.path);
            candidate.visible = false;
            try { savePreview(config.evidence + '/without-' + row.id + '.png',meta.canvas); }
            finally { candidate.visible = true; }
            meta.hiddenPreviews.push(row.id);
        }
        inspectOfferAlternate(meta);
        write(config.manifest, json(meta), 'w');
    }
    function inspectOfferAlternate(meta) {
        var rows = meta.layers;
        for (var i=0; i<rows.length; i++) {
            var active = rows[i], w = active.bounds[2]-active.bounds[0], h = active.bounds[3]-active.bounds[1];
            if (!active.visible || active.kind!=='LayerKind.SMARTOBJECT' ||
                w<meta.canvas[0]*.36 || h<meta.canvas[1]*.16) continue;
            for (var j=0; j<rows.length; j++) {
                var alternate = rows[j], aw = alternate.bounds[2]-alternate.bounds[0];
                var ah = alternate.bounds[3]-alternate.bounds[1];
                if (alternate.visible || alternate.kind!==active.kind ||
                    alternate.path.slice(0,-1).join('/')!==active.path.slice(0,-1).join('/') ||
                    aw<meta.canvas[0]*.19 || ah<meta.canvas[1]*.23 || aw/ah>=w/h*.82) continue;
                var original = layerAt(source,active.path), replacement = layerAt(source,alternate.path);
                original.visible = false;
                replacement.visible = true;
                try { savePreview(config.evidence+'/alternate-'+alternate.id+'.png',meta.canvas); }
                finally { original.visible = true; replacement.visible = false; }
                meta.offerAlternates.push({active:active.id,alternate:alternate.id});
                return;
            }
        }
    }
    function psdOptions() {
        var options = new PhotoshopSaveOptions();
        options.layers = true;
        options.embedColorProfile = true;
        return options;
    }
    function prepareScene() {
        var elements = [];
        if (config.standard || config.artwork === 'text') {
            for (var role in config.paths) {
                for (var i=0; i<config.paths[role].length; i++) {
                    elements.push(layerAt(source,config.paths[role][i]));
                }
            }
        } else {
            elements.push(layerAt(source,config.paths.copyGroup));
        }
        var shown = [];
        for (var j=0; j<elements.length; j++) {
            shown.push(elements[j].visible);
            elements[j].visible = false;
        }
        try {
            if (config.sceneInsets) {
                var canvasWidth=source.width, oldHeight=source.height.as('px');
                source.resizeCanvas(canvasWidth,px(oldHeight+config.sceneInsets.top),AnchorPosition.BOTTOMLEFT);
                source.resizeCanvas(canvasWidth,px(oldHeight+config.sceneInsets.top+config.sceneInsets.bottom),
                                    AnchorPosition.TOPLEFT);
            }
            source.saveAs(File(config.scene),psdOptions(),true,Extension.LOWERCASE);
            if (config.scenePreview) {
                // Exclude Photoshop's new background fill from the overscan
                // coverage check. Keep the saved scene's layer stack intact.
                var bottom=source.layers[source.layers.length-1];
                var lockedBackground=bottom.typename==='ArtLayer' && bottom.isBackgroundLayer && bottom.visible;
                if (lockedBackground) bottom.visible=false;
                try { source.saveAs(File(config.scenePreview),new PNGSaveOptions(),true,Extension.LOWERCASE); }
                finally { if (lockedBackground) bottom.visible=true; }
                write(config.scenePreview+'.json',json({lockedBackground:lockedBackground}),'w');
            }
        }
        finally {
            for (var k=0; k<elements.length; k++) elements[k].visible = shown[k];
        }
    }
    function fit(layer, targetWidth, x, y) {
        var b = bounds(layer);
        var scale = 100 * targetWidth / (b[2] - b[0]);
        if (!(scale > 0 && isFinite(scale))) throw Error('图层为空，无法排版。');
        layer.resize(scale,scale,AnchorPosition.MIDDLECENTER);
        b = bounds(layer);
        layer.translate(px(x-(b[0]+b[2])/2),px(y-(b[1]+b[3])/2));
    }
    function color(red, green, blue) {
        var result = new SolidColor();
        result.rgb.red = red; result.rgb.green = green; result.rgb.blue = blue;
        return result;
    }
    function copyColors(doc, x, y, width) {
        var samples = [];
        for (var i=0; i<5; i++) {
            var sx = Math.max(1,Math.min(doc.width.as('px')-2, Math.round(x + (i-2)*width*.14)));
            var sy = Math.max(1,Math.min(doc.height.as('px')-2, Math.round(y)));
            var sampler = doc.colorSamplers.add([px(sx),px(sy)]);
            try {
                var rgb = sampler.color.rgb;
                samples.push([rgb.red,rgb.green,rgb.blue]);
            } finally { sampler.remove(); }
        }
        return samples;
    }
    function contrast(doc, x, y, width) {
        var samples=copyColors(doc,x,y,width);
        for (var i=0;i<samples.length;i++) samples[i]=.2126*samples[i][0]+.7152*samples[i][1]+.0722*samples[i][2];
        samples.sort(function (a,b) {return a-b;});
        return samples[2] >= 145 ? 'black' : 'white';
    }
    function placeScene(doc, spec) {
        var p = spec.layout, w = spec.width, h = spec.height;
        if (config.artwork === 'portrait') {
            var ground = doc.activeLayer;
            ground.name = '原场景背景延伸';
            var base = spec.backdrop[0];
            doc.selection.selectAll();
            try { doc.selection.fill(color(base[1],base[2],base[3])); }
            finally { doc.selection.deselect(); }
            if (p.top > 0) drawGradient(0,p.top/2,w,p.top/2,spec.backdrop);
        }

        var action = new ActionDescriptor();
        action.putPath(charIDToTypeID('null'),File(spec.sceneFile || config.scene));
        action.putEnumerated(charIDToTypeID('FTcs'),charIDToTypeID('QCSt'),charIDToTypeID('Qcsa'));
        executeAction(charIDToTypeID('Plc '),action,DialogModes.NO);
        var scene = doc.activeLayer;
        scene.name = '原主视觉 · 场景';
        var photoSize=spec.sceneCanvas || [source.width.as('px'),source.height.as('px')];
        var sceneWidth=photoSize[0]*p.scale, sceneHeight=photoSize[1]*p.scale;
        fit(scene,sceneWidth,p.left+sceneWidth/2,p.top+sceneHeight/2);
        if (config.artwork === 'text') return;
        if (config.standard) {
            var right = p.left+sceneWidth, bottom = p.top+sceneHeight;
            var joins = [];
            if (p.left>1) joins.push([p.left+34,h/2,p.left,h/2]);
            if (p.top>1) joins.push([w/2,p.top+28,w/2,p.top]);
            if (right<w-1) joins.push([right-34,h/2,right,h/2]);
            if (bottom<h-1) joins.push([w/2,bottom-Math.min(120,h*.12),w/2,bottom]);
            for (var j=0;j<joins.length;j++) {
                var join = joins[j];
                applyGradientMask(doc,scene,join[0],join[1],join[2],join[3],null,j>0,true);
            }
            return;
        }
        var tone = spec.backdrop[0];
        var dark = .2126*tone[1] + .7152*tone[2] + .0722*tone[3] < 100;
        if (p.left > 0) applyGradientMask(doc,scene,Math.min(p.left+40,w-2),h/2,p.left,h/2);
        else if (p.top > 0) applyGradientMask(doc,scene,w/2,p.top+(dark ? 19 : 7),w/2,p.top-.5);
        if (w === 600 && h === 500) {
            var fade = doc.artLayers.add();
            fade.name = dark ? '文案区场景色渐变' : '文案区浅色渐变';
            var fadeColor = dark ? color(tone[1],tone[2],tone[3]) : color(252,251,250);
            doc.selection.selectAll();
            try { doc.selection.fill(fadeColor); }
            finally { doc.selection.deselect(); }
            applyGradientMask(doc,fade,w/2,h*.97,w/2,h*(dark ? .57 : .47),
                              [[0,255,255,255],[.34,221,221,221],[.62,165,165,165],
                               [.80,90,90,90],[1,0,0,0]]);
        }
    }
    function placeCopy(doc, spec) {
        var p = spec.layout, paths = config.paths;
        var offerColor = spec.cta ? null : contrast(doc,p.offerX,p.offerY,p.offerWidth);
        var logoColor = spec.logo ? contrast(doc,p.copyX,p.logoY,p.logoWidth) : null;
        app.activeDocument = source;
        var backup = layerAt(source,paths.copyGroup).duplicate(doc,ElementPlacement.PLACEATBEGINNING);
        app.activeDocument = doc;
        backup.name = '原分组 · 文案备份';
        var title = layerAt(backup,paths.title.slice(1));
        var subtitle = [];
        for (var i=0; i<paths.subtitle.length; i++) subtitle.push(layerAt(backup,paths.subtitle[i].slice(1)));
        var ctaText = layerAt(backup,paths.ctaText.slice(1));
        var ctaBackground = layerAt(backup,paths.ctaBackground.slice(1));
        var offer = layerAt(backup,paths.offer.slice(1));
        if (spec.cta_text && paths.offer.join('/') === paths.ctaText.join('/')) {
            offer = offer.duplicate(offer,ElementPlacement.PLACEBEFORE);
        }
        var copy = groupLayers(doc,'活动标题',[title]);
        fit(copy,p.titleWidth,p.copyX,p.titleY);
        if (subtitle.length) {
            var sub = groupLayers(doc,'活动副标题',subtitle);
            fit(sub,p.subtitleWidth,p.copyX,p.subtitleY);
        }

        if (spec.cta) {
            if (spec.cta_text) replaceButtonText(ctaText,bounds(ctaBackground),spec.cta_text);
            var button = groupLayers(doc,'优惠按钮',[ctaText,ctaBackground]);
            fit(button,p.ctaWidth,p.copyX,p.ctaY);
        }
        if (!spec.cta || config.standaloneOffer || spec.cta_text) {
            var discount = groupLayers(doc,'独立主优惠',[offer]);
            if (!config.standaloneOffer) {
                var wording = offer.textItem.contents;
                var withoutArrow = wording.replace(/\s*[>›»→]\s*$/,'');
                if (wording !== withoutArrow) offer.textItem.contents = withoutArrow;
            }
            if (!spec.cta) offer.textItem.color = offerColor === 'black' ? color(9,9,10) : color(255,255,255);
            offer.visible = true;
            fit(discount,p.offerWidth,p.offerX,p.offerY);
        }
        // The background smart object retains the original scene layers.
        // Remove unused copy alternatives so that a no-button PSD contains no CTA.
        backup.remove();
        if (logoColor) fit(copyLogo(doc,logoColor),p.logoWidth,p.copyX,p.logoY);
        return logoColor || 'none';
    }
    function replaceButtonText(layer, area, wording) {
        if (layer.kind !== LayerKind.TEXT) throw Error('活动预设需要可编辑的原按钮文字。');
        layer.textItem.contents = wording;
        try { layer.textItem.capitalization = TextCase.NORMAL; } catch (ignored) {}
        var text = bounds(layer), w = text[2]-text[0], h = text[3]-text[1];
        var maxWidth = (area[2]-area[0])*.82, maxHeight = (area[3]-area[1])*.64;
        fit(layer,Math.min(w,maxWidth,w*maxHeight/h),(area[0]+area[2])/2,(area[1]+area[3])/2);
    }
    function buttonLabels(group, labels) {
        for (var i=0; i<group.layers.length; i++) {
            var layer=group.layers[i];
            if (!layer.visible) continue;
            if (layer.typename === 'LayerSet') buttonLabels(layer,labels);
            else if (layer.kind === LayerKind.TEXT) labels.push(layer);
        }
    }
    function prepareTextButton(doc, spec) {
        if (!spec.cta) return null;
        var button = copyTextRole(doc,'cta','原优惠按钮');
        if (spec.cta_text) {
            var labels = [];
            if (button) buttonLabels(button,labels);
            if (labels.length !== 1) throw Error('活动预设需要可编辑的原按钮文字。');
            replaceButtonText(labels[0],bounds(button),spec.cta_text);
        }
        return button;
    }
    function copyLogo(doc, logoColor) {
        logo = app.open(File(logoColor === 'black' ? config.blackLogo : config.whiteLogo));
        app.activeDocument = logo;
        var brand = logo.activeLayer.duplicate(doc,ElementPlacement.PLACEATBEGINNING);
        logo.close(SaveOptions.DONOTSAVECHANGES);
        logo = null;
        app.activeDocument = doc;
        brand.name = 'LUVME Logo · ' + (logoColor === 'black' ? '黑色' : '白色');
        return brand;
    }
    function copyTextRole(doc, key, name) {
        var paths = config.paths[key], copies = [];
        if (!paths.length) return null;
        for (var i=0; i<paths.length; i++) {
            app.activeDocument = source;
            var copy = layerAt(source,paths[i]).duplicate(doc,ElementPlacement.PLACEATBEGINNING);
            app.activeDocument = doc;
            copy.visible = true;
            copies.push(copy);
        }
        app.activeDocument = doc;
        return groupLayers(doc,name,copies);
    }
    function placeText(doc, spec) {
        var w = spec.width, h = spec.height, tune = spec.adjustments || {};
        var banner = copyTextRole(doc,'banner','原活动条');
        var bannerHeight = 0;
        if (banner) {
            var b = bounds(banner);
            var width = w*(h<=260 ? 1.35 : 1.6);
            bannerHeight = width * (b[3]-b[1])/(b[2]-b[0]);
            fit(banner,width,w/2,bannerHeight/2);
        }
        var logoColor = spec.logo ? contrast(doc,w/2,bannerHeight+h*.13,w*.16) : null;
        var offerRole = h>w && config.paths.offerVertical.length ? 'offerVertical' : 'offer';
        var items = [
            {layer:logoColor ? copyLogo(doc,logoColor) : (spec.preset ? copyTextRole(doc,'originalLogo','原品牌 Logo') : null), width:w*.15, height:h*.07},
            {layer:copyTextRole(doc,'heading','活动标题'), width:w*.46, height:h*.10},
            {layer:copyTextRole(doc,offerRole,'原矢量主优惠'), width:w*Math.min(.90,.79*(tune.offerScale || 100)/100), height:h*.54},
            {layer:copyTextRole(doc,'date','原活动日期或细则'), width:w*.46, height:h*.085},
            {layer:prepareTextButton(doc,spec), width:w*.34, height:h*.105}
        ];
        var active = [], total = 0, widest = 0;
        var gap = Math.min(24,Math.max(9,h*.036));
        for (var i=0; i<items.length; i++) {
            var item = items[i];
            if (!item.layer) continue;
            var box = bounds(item.layer), bw = box[2]-box[0], bh = box[3]-box[1];
            if (!(bw > 0 && bh > 0)) throw Error('纯文案排版遇到空图层。');
            item.width = Math.min(item.width,item.height*bw/bh);
            item.height = bh*item.width/bw;
            widest = Math.max(widest,item.width);
            total += item.height;
            active.push(item);
        }
        var top = bannerHeight + h*.05, bottom = h*.94;
        var gaps = gap*(active.length-1);
        var scale = Math.min(1,(bottom-top-gaps)/total);
        if (!(scale > 0)) throw Error('活动条过高，纯文案的排版空间不足。');
        var height = scale*total+gaps;
        var row = Math.max(top,Math.min(bottom-height,(top+bottom-height)/2+h*(tune.copyY || 0)/100));
        var margin = widest*scale/2+8;
        var x = Math.max(margin,Math.min(w-margin,w*(.5+(tune.copyX || 0)/100)));
        for (var j=0; j<active.length; j++) {
            var current = active[j];
            fit(current.layer,current.width*scale,x,row+current.height*scale/2);
            row += current.height*scale+gap;
        }
        return logoColor || 'none';
    }
    function groupLayers(doc, name, layers) {
        var group = doc.layerSets.add();
        group.name = name;
        var marker = group.artLayers.add();
        for (var i=0; i<layers.length; i++) layers[i].move(marker,ElementPlacement.PLACEBEFORE);
        marker.remove();
        return group;
    }
    function standardText(doc, path, name, style, override) {
        var original = layerAt(source,path).textItem;
        var layer = doc.artLayers.add();
        layer.kind = LayerKind.TEXT;
        layer.name = name;
        var item = layer.textItem;
        item.kind = TextType.POINTTEXT;
        item.position = [px(0),px(120)];
        item.font = style[0];
        if (item.font !== style[0]) throw Error('缺少版位指定字体 '+style[0]+'，请在 Photoshop 主机安装后重试。');
        item.size = UnitValue(style[1],'pt');
        item.useAutoLeading = false;
        item.leading = UnitValue(style[2],'pt');
        item.justification = Justification.CENTER;
        if (override === null) {
            try { item.capitalization = original.capitalization; } catch (ignored) {}
        }
        try { item.color = original.color; }
        catch (error) { throw Error('LAYOUT_REVIEW: 无法读取「'+name+'」的原稿文字颜色，请确认可编辑图层。'); }
        var content = override === null ? original.contents : override;
        item.contents = content;
        return {layer:layer, text:content, leading:style[2]};
    }
    function measureText(element, width, wrap, useInkHeight) {
        var item = element.layer.textItem, lines = [], existing = element.text.split(/\r\n|\r|\n/);
        for (var line=0;line<existing.length;line++) {
            if (!wrap) {
                lines.push(existing[line]);
                continue;
            }
            var words = existing[line].split(/([ \t]+)/), row = '', spaces = '';
            for (var i=0;i<words.length;i++) {
                var word = words[i];
                if (!word) continue;
                if (/^[ \t]+$/.test(word)) { spaces += word; continue; }
                var joined = row+spaces+word;
                item.contents = joined;
                var test = bounds(element.layer);
                if (row && test[2]-test[0]>width) {
                    lines.push(row);
                    row=word;
                } else row=joined;
                spaces='';
            }
            lines.push(row+spaces);
        }
        if (!wrap && lines.length!==1) return false;
        item.contents=lines.join('\r');
        var b=bounds(element.layer);
        element.width=b[2]-b[0];
        var inkHeight=b[3]-b[1];
        element.height=useInkHeight ? inkHeight : Math.max(lines.length*element.leading,inkHeight);
        return element.height>0 && element.width>0 && element.width<=width;
    }
    function moveCenter(layer, x, y) {
        var b=bounds(layer);
        layer.translate(px(x-(b[0]+b[2])/2),px(y-(b[1]+b[3])/2));
    }
    function relativeLuminance(rgb) {
        function linear(value) {
            var normalized=value/255;
            return normalized<=.04045?normalized/12.92:Math.pow((normalized+.055)/1.055,2.4);
        }
        return .2126*linear(rgb[0])+.7152*linear(rgb[1])+.0722*linear(rgb[2]);
    }
    function contrastRatio(one,two) {
        return (Math.max(one,two)+.05)/(Math.min(one,two)+.05);
    }
    function washFromSource(doc, spec, box, items, x, y, gapFactor) {
        if (config.artwork!=='portrait') return;
        var width=spec.width, height=spec.height, w=width/2, h=height/2, safety=Math.max(16,Math.min(width,height)*.048);
        var samples=[], lineY=y, before=Infinity;
        for (var i=0;i<items.length;i++) {
            var part=items[i];
            if (part.kind==='text') {
                var ink=part.layer.textItem.color.rgb;
                var textLight=relativeLuminance([ink.red,ink.green,ink.blue]);
                var background=copyColors(doc,x,lineY+part.height/2,part.width);
                for (var b=0;b<background.length;b++) {
                    samples.push({text:textLight,background:background[b]});
                    before=Math.min(before,contrastRatio(textLight,relativeLuminance(background[b])));
                }
            }
            lineY+=part.height+part.gap*gapFactor;
        }
        if (before>=3 || !samples.length) return;
        var fade=null;
        if (box[0]<=safety && box[2]>=width-safety) {
            if (box[1]>safety && box[3]>=height-safety) fade=[w,y+12,w,box[1]-1];
            else if (box[3]<height-safety && box[1]<=safety) fade=[w,lineY-12,w,box[3]+1];
        } else if (box[0]<=safety) fade=[x+Math.min(80,(box[2]-box[0])*.15),h,box[2]+1,h];
        else if (box[2]>=width-safety) fade=[x-Math.min(80,(box[2]-box[0])*.15),h,box[0]-1,h];
        if (spec.portraitFraming && spec.portraitFraming.bottomInset!=null) {
            fade=[w,height*.97,w,Math.max(box[1],height*.56)];
        }
        if (!fade) return;
        var palette=copyColors(doc,w,height*.12,width*.88)
            .concat(copyColors(doc,w,height*.85,width*.88),copyColors(doc,x,y,width*.5));
        var best=before, chosen=null;
        for (var p=0;p<palette.length;p++) {
            var swatch=palette[p], score=Infinity;
            for (var k=0;k<samples.length;k++) {
                var sample=samples[k], background=sample.background;
                var blended=[.82*swatch[0]+.18*background[0],.82*swatch[1]+.18*background[1],.82*swatch[2]+.18*background[2]];
                score=Math.min(score,contrastRatio(sample.text,relativeLuminance(blended)));
            }
            if (score>best+.05) { best=score; chosen=swatch; }
        }
        if (!chosen || best<3) return;
        var layer=doc.artLayers.add();
        layer.name='文案留白柔和渐变';
        for (var n=0;n<doc.layers.length;n++) {
            if (doc.layers[n].name==='原主视觉 · 场景') {
                layer.move(doc.layers[n],ElementPlacement.PLACEBEFORE);
                break;
            }
        }
        doc.activeLayer=layer;
        doc.selection.selectAll();
        try { doc.selection.fill(color(chosen[0],chosen[1],chosen[2])); }
        finally { doc.selection.deselect(); }
        layer.opacity=82;
        applyGradientMask(doc,layer,fade[0],fade[1],fade[2],fade[3]);
    }
    function styledCopy(doc, spec) {
        var rule=spec.typography, paths=config.paths, tune=spec.adjustments || {};
        var centerInk=rule.centerInk===true;
        var framing=spec.portraitFraming || {};
        var singleLines=framing.singleLine || [];
        var useButton=Boolean(spec.cta_text || spec.preserve_source_elements && paths.ctaText.length);
        var items=[], roles=['eyebrow','headline','art','description','date'];
        var names={eyebrow:'活动眉题',headline:'活动主标题',description:'活动说明',date:'活动日期与细则'};
        var logo=copyTextRole(doc,'logo','原品牌 Logo');
        if (logo) items.push({layer:logo, kind:'logo', gap:7});
        for (var r=0;r<roles.length;r++) {
            var role=roles[r];
            if (role==='art') {
                var art=copyTextRole(doc,role,'原活动装饰文字');
                if (art) items.push({layer:art,kind:'art',gap:rule.gaps[1]});
                continue;
            }
            var gap = 0;
            // Keep the regular homepage's existing spacing.
            if (role==='description' || (!centerInk && role!=='date')) gap=rule.gaps[2];
            else if (role==='eyebrow') gap=rule.gaps[0];
            else if (role==='headline') gap=rule.gaps[1];
            for (var j=0;j<paths[role].length;j++) {
                var text = standardText(doc,paths[role][j],names[role],rule[role],null);
                text.kind='text';
                text.role=role;
                text.gap=role==='description' && j<paths[role].length-1 ? 4 : gap;
                items.push(text);
            }
        }
        var dateAt=items.length-paths.date.length;
        if (paths.ctaText.length && config.ctaContainsOffer && (spec.cta_text || !useButton)) {
            var offer = layerAt(source,paths.ctaText[0]).textItem.contents.replace(/\s*[>›»→]\s*$/,'');
            var discount=standardText(doc,paths.ctaText[0],'原优惠文案',rule.description,offer);
            discount.kind='text';
            discount.gap=rule.gaps[2];
            items.splice(dateAt++,0,discount);
        }
        if (useButton) {
            var label=standardText(doc,paths.ctaText[0],'按钮文字',rule.cta,spec.cta_text || null);
            label.kind='button';
            label.gap=rule.gaps[3];
            label.background=copyTextRole(doc,'ctaBackground','原按钮底');
            items.splice(dateAt,0,label);
        }
        var result=null;
        for (var k=0;k<spec.regions.length;k++) {
            var region=spec.regions[k], width=Math.min(rule.copyWidth,region[2]-region[0]);
            // Try margins before testing the full safe region.
            for (var gapFactor=1;gapFactor>=(centerInk?1:.5);gapFactor-=.5) {
                var height=0, widest=0, fits=true;
                for (var i=0;i<items.length;i++) {
                    var element=items[i];
                    if (element.kind==='button') {
                        fits=rule.button[0]<=width && measureText(element,rule.button[0]-24,false,centerInk) && element.height<=rule.button[1]-8;
                        element.width=rule.button[0];
                        element.height=rule.button[1];
                    } else if (element.kind==='text') {
                        var wrap=true;
                        for (var m=0;m<singleLines.length;m++) {
                            if (element.role===singleLines[m]) wrap=false;
                        }
                        fits=measureText(element,width,wrap,centerInk);
                    } else {
                        var b=bounds(element.layer), bw=b[2]-b[0], bh=b[3]-b[1];
                        fits=bw>0 && bh>0;
                        element.width=Math.min(bw,width*(element.kind==='logo'?.29:.65),bh>0?bw*spec.height*.11/bh:0);
                        element.height=fits?element.width*bh/bw:0;
                    }
                    if (!fits) break;
                    widest=Math.max(widest,element.width);
                    height+=element.height+(i<items.length-1?element.gap*gapFactor:0);
                }
                var top=(region[1]+region[3]-height)/2;
                if (framing.bottomInset!=null) top=spec.height-framing.bottomInset-height;
                else if (centerInk) top=(spec.height-height)/2;
                if (fits && top>=region[1] && top+height<=region[3]) {
                    result={region:region,width:widest,height:height,gapFactor:gapFactor,top:top};
                    break;
                }
            }
            if (result) break;
        }
        if (!result) {
            if (spec.portraitFraming) {
                throw Error('LAYOUT_REVIEW: '+spec.channel+' '+spec.width+'×'+spec.height+' 无法按指定字号和行数在构图区放下全部文案，请核对取景与文案。');
            }
            var requirement=centerInk?' 的文案按指定字号和间距居中后无法避开人脸或画布边缘。':' 的文案在指定字号下无法完整排进安全区域。';
            throw Error('LAYOUT_REVIEW: '+spec.channel+' '+spec.width+'×'+spec.height+requirement+'请补充构图说明。');
        }
        for (var n=0;n<items.length;n++) {
            items[n].layer.visible=false;
            if (items[n].background) items[n].background.visible=false;
        }
        var box=result.region;
        var aimX=spec.copyCenterX;
        if (aimX==null) aimX=(box[0]+box[2])/2;
        if (framing.bottomInset==null) aimX+=spec.width*(tune.copyX || 0)/100;
        var x=Math.max(box[0]+result.width/2,Math.min(box[2]-result.width/2,aimX));
        var y=centerInk?result.top:Math.max(box[1],Math.min(box[3]-result.height,result.top+spec.height*(tune.copyY || 0)/100));
        washFromSource(doc,spec,box,items,x,y,result.gapFactor);
        for (var q=0;q<items.length;q++) {
            var part=items[q], mid=y+part.height/2;
            if (part.kind==='button') {
                part.background.visible=true;
                doc.activeLayer=part.background;
                var area=bounds(part.background);
                part.background.resize(100*part.width/(area[2]-area[0]),100*part.height/(area[3]-area[1]),AnchorPosition.MIDDLECENTER);
                moveCenter(part.background,x,mid);
                part.layer.visible=true;
                part.layer.move(part.background,ElementPlacement.PLACEBEFORE);
                doc.activeLayer=part.layer;
                moveCenter(part.layer,x,mid);
            } else if (part.kind==='text') {
                part.layer.visible=true;
                doc.activeLayer=part.layer;
                moveCenter(part.layer,x,mid);
            } else {
                part.layer.visible=true;
                doc.activeLayer=part.layer;
                fit(part.layer,part.width,x,mid);
            }
            y+=part.height+part.gap*result.gapFactor;
        }
        return 'none';
    }
    function render() {
        for (var i=0; i<config.specs.length; i++) {
            var spec = config.specs[i];
            output = app.documents.add(px(spec.width),px(spec.height),72,spec.stem,NewDocumentMode.RGB,
                                       DocumentFill.TRANSPARENT,1,BitsPerChannelType.EIGHT,'sRGB IEC61966-2.1');
            placeScene(output,spec);
            var logoColor = config.standard ? styledCopy(output,spec) :
                (config.artwork === 'text' ? placeText(output,spec) : placeCopy(output,spec));
            output.saveAs(File(config.output+'/'+spec.channel+'/'+spec.stem+'.psd'),psdOptions(),true,Extension.LOWERCASE);
            output.close(SaveOptions.DONOTSAVECHANGES);
            output = null;
            write(config.progress,spec.stem+'\t'+logoColor+(config.artwork === 'text' ? '' : '|person')+'\n','a');
        }
    }
    // Mask and color gradient share the same Photoshop action.
    function applyGradientMask(doc,layer,x,y,endX,endY,stops,reuse,edgeOnly) {
        var id=charIDToTypeID;
        doc.activeLayer=layer;
        var mask=new ActionDescriptor(), channel=new ActionReference();
        mask.putClass(id('Nw  '),id('Chnl'));
        channel.putEnumerated(id('Chnl'),id('Chnl'),id('Msk '));
        mask.putReference(id('At  '),channel);
        mask.putEnumerated(id('Usng'),id('UsrM'),id('RvlA'));
        if (!reuse) executeAction(id('Mk  '),mask,DialogModes.NO);
        var select=new ActionDescriptor();
        select.putReference(id('null'),channel);
        executeAction(id('slct'),select,DialogModes.NO);

        if (edgeOnly) {
            var w=doc.width.as('px'), h=doc.height.as('px');
            var left=x>endX?0:(x<endX?x:0), right=x>endX?x:w;
            var top=y>endY?0:(y<endY?y:0), bottom=y>endY?y:h;
            doc.selection.select([[left,top],[right,top],[right,bottom],[left,bottom]]);
        }
        try { drawGradient(x,y,endX,endY,stops || [[0,255,255,255],[1,0,0,0]]); }
        finally { if (edgeOnly) doc.selection.deselect(); }
        var composite=new ActionReference(), choose=new ActionDescriptor();
        composite.putEnumerated(id('Chnl'),id('Chnl'),id('RGB '));
        choose.putReference(id('null'),composite);
        executeAction(id('slct'),choose,DialogModes.NO);
    }
    function drawGradient(x,y,endX,endY,stops) {
        var id=charIDToTypeID;
        function point(x,y) {
            var value=new ActionDescriptor();
            value.putUnitDouble(id('Hrzn'),id('#Pxl'),x);
            value.putUnitDouble(id('Vrtc'),id('#Pxl'),y);
            return value;
        }
        var grad=new ActionDescriptor();
        grad.putObject(id('From'),id('Pnt '),point(x,y));
        grad.putObject(id('T   '),id('Pnt '),point(endX,endY));
        grad.putEnumerated(id('Type'),id('GrdT'),id('Lnr '));
        grad.putBoolean(id('Dthr'),true);
        grad.putBoolean(id('UsMs'),true);
        var ramp=new ActionDescriptor();
        ramp.putString(id('Nm  '),'主视觉背景衔接');
        ramp.putEnumerated(id('GrdF'),id('GrdF'),id('CstS'));
        ramp.putDouble(id('Intr'),4096);
        var colors=new ActionList(), opacities=new ActionList();
        for (var i=0;i<stops.length;i++) {
            var rgb=new ActionDescriptor(), stop=new ActionDescriptor(), opacity=new ActionDescriptor();
            var values=stops[i];
            var location=Math.round(values[0]*4096);
            rgb.putDouble(id('Rd  '),values[1]);
            rgb.putDouble(id('Grn '),values[2]);
            rgb.putDouble(id('Bl  '),values[3]);
            stop.putObject(id('Clr '),id('RGBC'),rgb);
            stop.putEnumerated(id('Type'),id('Clry'),id('UsrS'));
            stop.putInteger(id('Lctn'),location);
            stop.putInteger(id('Mdpn'),50);
            colors.putObject(id('Clrt'),stop);
            opacity.putUnitDouble(id('Opct'),id('#Prc'),100);
            opacity.putInteger(id('Lctn'),location);
            opacity.putInteger(id('Mdpn'),50);
            opacities.putObject(id('TrnS'),opacity);
        }
        ramp.putList(id('Clrs'),colors);
        ramp.putList(id('Trns'),opacities);
        grad.putObject(id('Grad'),id('Grdn'),ramp);
        executeAction(id('Grdn'),grad,DialogModes.NO);
    }

    try {
        app.preferences.rulerUnits = Units.PIXELS;
        app.preferences.maximizeCompatibility = QueryStateType.ALWAYS;
        app.displayDialogs = DialogModes.NO;
        source = app.open(File(config.source));
        if (source.mode !== DocumentMode.RGB || source.bitsPerChannel !== BitsPerChannelType.EIGHT) {
            throw Error('请提供 8 位 RGB 的活动 PSD。');
        }
        if (config.mode === 'inspect') inspect();
        else if (config.mode === 'scene') prepareScene();
        else if (config.mode === 'render') render();
        else throw Error('未知试点工序。');
    } catch (error) {
        throw Error(config.mode + ' / JS ' + error.line + ' / ' + error.message);
    } finally {
        if (output) output.close(SaveOptions.DONOTSAVECHANGES);
        if (logo) logo.close(SaveOptions.DONOTSAVECHANGES);
        if (source) source.close(SaveOptions.DONOTSAVECHANGES);
        app.preferences.rulerUnits = oldUnits;
        app.preferences.maximizeCompatibility = oldCompatibility;
        app.displayDialogs = oldDialogs;
        try { if (previous) app.activeDocument = previous; } catch (ignored) {}
    }
})();
