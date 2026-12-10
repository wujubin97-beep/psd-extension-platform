(function () {
    var config = campaignJob;

    function px(value) { return value.as('px'); }
    function unit(value) { return UnitValue(value, 'px'); }
    function bounds(layer) {
        var box = layer.bounds;
        var l = px(box[0]), t = px(box[1]), r = px(box[2]), b = px(box[3]);
        return {left:l, top:t, width:r-l, height:b-t, x:(l+r)/2, y:(t+b)/2};
    }
    function position(layer, scale, sx, sy, tx, ty) {
        var before = bounds(layer);
        if (!(scale > 0 && before.width > 0 && before.height > 0)) {
            throw Error('图层为空或不可缩放：' + layer.name);
        }
        if (Math.abs(scale - 1) > .00001) {
            layer.resize(scale*100, scale*100, AnchorPosition.MIDDLECENTER);
        }
        var after = bounds(layer);
        layer.translate(unit(tx+(before.x-sx)*scale-after.x),unit(ty+(before.y-sy)*scale-after.y));
    }
    function center(layer, scale, tx, ty) {
        var box = bounds(layer);
        position(layer,scale,box.x,box.y,tx,ty);
    }
    function hasLegacyStructure(doc) {
        var layers = doc.layers;
        return px(doc.width) === 1920 && px(doc.height) === 820 && layers.length === 7 &&
            layers[0].name === 'KV' && !layers[0].visible && layers[1].name === 'Frame 100' &&
            layers[2].name === '矩形 1' && layers[3].name === '组 4' &&
            layers[3].typename === 'LayerSet' && layers[3].layers.length === 2 &&
            layers[3].layers[0].name === '组 3 拷贝' && layers[3].layers[0].layers.length === 2 &&
            layers[3].layers[1].name === '组 2' && layers[3].layers[1].layers.length === 2 &&
            layers[4].name === '组 9 拷贝' && layers[5].name === '组 9' && layers[6].name === '背景';
    }
    function groupLayers(doc, name, layers) {
        var group = doc.layerSets.add();
        group.name = name;
        var marker = group.artLayers.add();
        for (var i=0;i<layers.length;i++) {
            try { layers[i].move(marker,ElementPlacement.PLACEBEFORE); }
            catch (error) { throw Error(name+" / "+layers[i].name+" / "+error); }
        }
        marker.remove();
        return group;
    }
    function normalizePortraitCampaign(doc) {
        var top=doc.layers;
        if (px(doc.width)!==1920 || px(doc.height)!==820 || top.length!==36 ||
            top[0].name!=='组 8' || top[0].typename!=='LayerSet' ||
            top[1].name!=='矩形 2' || top[2].name!=='SHOP NOW' ||
            top[6].name!=='组 4' || top[6].typename!=='LayerSet') return false;
        var copy=top[6].layers;
        if (copy.length!==2 || copy[0].name!=='组 3 拷贝' || copy[1].name!=='组 2') return false;
        var extras=copy[1].layers;
        if (extras.length!==6 || extras[0].name!=='矩形 1' ||
            extras[2].name!=='组 7' || !/^UP TO.*OFF$/.test(extras[3].name) ||
            extras[3].name!==extras[5].name) return false;
        var strip=[top[0],top[1]], cta=[top[2],extras[0]], title=copy[0];
        var subtitle=extras[2], date=extras[1], discount=[extras[3],extras[5]];
        var background=[];
        for (var i=0;i<top.length;i++) {
            if (i!==0 && i!==1 && i!==2 && i!==6 && top[i].visible) background.push(top[i]);
        }
        var base=background[background.length-1];
        if (base.isBackgroundLayer) base.isBackgroundLayer=false;
        var backgroundSource=groupLayers(doc,'背景原始图层',background);
        var headline=groupLayers(doc,'OFFER',[title,discount[0],discount[1]]);
        var discountOnly=groupLayers(doc,'OFFER_ONLY',[
            discount[0].duplicate(doc,ElementPlacement.PLACEATBEGINNING),
            discount[1].duplicate(doc,ElementPlacement.PLACEATBEGINNING)
        ]);
        discountOnly.visible=false;
        var roles=[headline,groupLayers(doc,'CTA',cta),groupLayers(doc,'STRIP',strip),
            groupLayers(doc,'SUBTITLE',[subtitle]),groupLayers(doc,'DATE',[date])];
        for (var j=0;j<doc.layers.length;j++) {
            if (doc.layers[j].name==='组 4') doc.layers[j].visible=false;
        }
        makeBackdrop(doc,backgroundSource,roles);
        return true;
    }
    function normalizeGroupedCampaign(doc) {
        var top=doc.layers;
        if (top.length!==7 || top[0].name!=='Frame 100' || top[1].visible ||
            top[2].name!=='组 3 拷贝' || top[3].name!=='字体' ||
            top[3].typename!=='LayerSet' || top[3].layers.length!==2 ||
            top[4].name!=='背景 拷贝' || top[5].visible || top[6].name!=='背景') return false;
        var extras=top[3].layers[1];
        if (extras.name!=='组 2' || extras.typename!=='LayerSet' || extras.layers.length!==3 ||
            extras.layers[0].name!=='SHOP NOW' || extras.layers[2].name!=='组 7') return false;
        var strip=top[0], offer=top[2], copy=top[3], background=top[4], base=top[6];
        var button=extras.layers[0], date=extras.layers[1], subtitle=extras.layers[2];
        if (base.isBackgroundLayer) base.isBackgroundLayer=false;
        var backgroundSource=groupLayers(doc,'背景原始图层',[background,base]);
        var headline=groupLayers(doc,'OFFER',[offer]);
        strip.name='STRIP';
        var roles=[headline,strip,groupLayers(doc,'CTA',[button]),groupLayers(doc,'DATE',[date]),
            groupLayers(doc,'SUBTITLE',[subtitle])];
        copy.visible=false;
        makeBackdrop(doc,backgroundSource,roles);
        return true;
    }
    function makeBackdrop(doc,backgroundSource,roles) {
        for (var k=0;k<roles.length;k++) roles[k].visible=false;
        var sampleDoc=doc.duplicate('背景工作副本',true);
        var sample;
        try { sample=sampleDoc.activeLayer.duplicate(doc,ElementPlacement.PLACEATBEGINNING); }
        finally { sampleDoc.close(SaveOptions.DONOTSAVECHANGES); }
        app.activeDocument=doc;
        doc.activeLayer=sample;
        executeAction(stringIDToTypeID('newPlacedLayer'),undefined,DialogModes.NO);
        var backdrop=doc.activeLayer;
        backdrop.name='BG';
        backdrop.move(backgroundSource,ElementPlacement.PLACEBEFORE);
        backgroundSource.visible=false;
        for (var m=0;m<roles.length;m++) roles[m].visible=true;
    }
    function resolve(doc, legacy) {
        var layers = doc.layers;
        if (legacy) {
            var title = layers[3].layers[0].layers, extras = layers[3].layers[1].layers;
            return {BG:layers[4], backup:layers[5], STRIP:layers[1], CTA:layers[2],
                OFFER:title[0], OFFER_VERTICAL:title[1], SUBTITLE:extras[0], DATE:extras[1]};
        }
        var accepted = {BG:1, OFFER:1, OFFER_VERTICAL:1, OFFER_ONLY:1, CTA:1, SUBTITLE:1, DATE:1, STRIP:1, LOGO:1};
        var roles = {};
        for (var i=0; i<layers.length; i++) {
            var layer = layers[i];
            var key = layer.name.replace(/^\s+|\s+$/g,'').toUpperCase();
            if (accepted.hasOwnProperty(key)) {
                if (roles[key]) throw Error('顶层角色重复：'+key);
                roles[key] = layer;
            } else if (layer.visible) {
                throw Error('未识别的可见顶层图层：'+layer.name+'。请按主稿图层说明归组。');
            }
        }
        if (!roles.BG || !roles.OFFER) {
            throw Error('主稿需要独立的 BG 和 OFFER 顶层图层或组。');
        }
        return roles;
    }
    function show(layer, visible) {
        if (layer) layer.visible = Boolean(visible);
    }
    function linear(n) {
        var v = n/255;
        return v <= .04045 ? v/12.92 : Math.pow((v+.055)/1.055,2.4);
    }
    function logoColor(doc, x, y, width) {
        var light = [];
        for (var i=0; i<7; i++) {
            var sample = doc.colorSamplers.add([unit(Math.round(x+width*(i+1)/8)),unit(Math.round(y+width*.12))]);
            try {
                var rgb = sample.color.rgb;
                light.push(.2126*linear(rgb.red)+.7152*linear(rgb.green)+.0722*linear(rgb.blue));
            } finally { sample.remove(); }
        }
        light.sort(function(a,b){return a-b;});
        return light[3] > .30 ? 'black' : 'white';
    }
    function addLogo(doc, width, x, y, whiteLogo, blackLogo) {
        var color = logoColor(doc,x,y,width);
        var asset = color === 'white' ? whiteLogo : blackLogo;
        app.activeDocument = asset;
        var layer = asset.activeLayer.duplicate(doc,ElementPlacement.PLACEATBEGINNING);
        app.activeDocument = doc;
        doc.activeLayer = layer;
        executeAction(stringIDToTypeID('newPlacedLayer'),undefined,DialogModes.NO);
        layer = doc.activeLayer;
        layer.name = 'LUVME Logo · '+(color==='white'?'白色':'黑色');
        var box = bounds(layer);
        var scale = width/box.width;
        layer.resize(scale*100,scale*100,AnchorPosition.MIDDLECENTER);
        box = bounds(layer);
        layer.translate(unit(x-box.left),unit(y-box.top));
        return color;
    }
    function layoutFor(spec, hasPerson) {
        var ratio=spec.width/spec.height;
        var thin=ratio>4, compact=spec.width<=320 || spec.height<=160;
        var story=spec.channel==='IG' && ratio<.70;
        var personBelow=hasPerson && (story || (spec.channel==='联盟' && ratio<.35));
        var side=hasPerson && ratio>1.22 && !thin;
        var split=hasPerson && !side && !thin;
        var google=spec.channel==='谷歌';
        var header=spec.channel==='FB主页' || spec.channel==='YTKV';
        var photoEnd=.61, offerWidth=.87, copyX=.5;
        if (compact) { photoEnd=.51; offerWidth=.91; }
        if (story) photoEnd=.54;
        if (thin && spec.logo) { offerWidth=.63; copyX=.59; }
        if (thin && hasPerson) copyX=.60;
        if (side) { offerWidth=header ? .51 : .47; copyX=.73; }
        return {thin:thin, compact:compact, side:side, split:split, google:google, portraitStrip:thin&&hasPerson, preserveCopy:hasPerson, personBelow:personBelow,
            photoEnd:photoEnd, copyEnd:story ? .85 : .96,
            subtitle:hasPerson || (!spec.onlyOffer && !google && !compact && !header && !story),
            offerWidth:offerWidth, copyX:copyX};
    }
    function composeNamed(roles, headline, spec, strip, left, top, layout) {
        var w=spec.width, h=spec.height;
        var tune=spec.adjustments || {};
        var secondaryWidth=layout.side ? .39 : .52;
        var items=[];
        if (layout.subtitle && roles.SUBTITLE) items.push({layer:roles.SUBTITLE, width:secondaryWidth});
        items.push({layer:headline, width:layout.offerWidth, offer:true});
        if ((layout.preserveCopy || !spec.onlyOffer) && roles.DATE) items.push({layer:roles.DATE, width:layout.side ? .27 : layout.portraitStrip ? .48 : .49});
        if (spec.cta) items.push({layer:roles.CTA, width:w<=160?.48:.28});
        var stripHeight=strip&&roles.STRIP?bounds(roles.STRIP).height:0;
        var start=top+Math.max(h*.13,stripHeight+(spec.logo?Math.min(w*.1,h*.12):0)+6);
        var end=top+h*.9;
        if (layout.split) { start=top+h*(layout.photoEnd+.025); end=top+h*layout.copyEnd; }
        if (layout.personBelow) { start=top+h*(spec.logo ? .13 : .085); end=top+h*.44; }
        if (layout.thin) { start=top+h*.06; end=top+h*.94; }
        var gap=Math.min(w,h)*(layout.compact?.024:.033);
        var desiredHeight=0;
        for (var i=0;i<items.length;i++) {
            var item=items[i], box=bounds(item.layer);
            var copyHeight=box.height;
            if (layout.portraitStrip && item.offer) copyHeight*=.60;
            var maxHeight=h*.12;
            if (layout.google) maxHeight=h*(item.layer===roles.SUBTITLE ? .053 : .044);
            if (layout.portraitStrip && !item.offer) maxHeight=h*.14;
            if (item.offer) maxHeight=h*(layout.thin ? .86 : .43);
            item.scale=Math.min(w*item.width/box.width,maxHeight/copyHeight);
            if (item.offer) item.scale*= (tune.offerScale || 100)/100;
            item.height=copyHeight*item.scale;
            desiredHeight+=item.height;
        }
        var fit=Math.min(1,(end-start-gap*(items.length-1))/desiredHeight);
        var y=(start+end-desiredHeight*fit-gap*(items.length-1))/2;
        for (var j=0;j<items.length;j++) {
            var part=items[j], height=part.height*fit;
            var opticalOffset=layout.portraitStrip && part.offer ? h*.10 : 0;
            center(part.layer,part.scale*fit,left+w*(layout.copyX+(tune.copyX || 0)/100),y+height/2+opticalOffset+h*(tune.copyY || 0)/100);
            y+=height+gap;
        }
    }
    function extendScene(backdrop, box, left, top, w, h) {
        // Sample the existing right-hand light field, below the overhead fixtures.
        var scale=Math.max((w+10)/(box.width*.32),(h+10)/(box.height*.65));
        center(backdrop,scale,left+w*.5-box.width*.33*scale,top+h*.5-box.height*.08*scale);
    }
    function blendScene(doc, backdrop, left, top, w, h, photoEnd, horizontal, personBelow, tune) {
        var box=bounds(backdrop);
        var crop=backdrop.duplicate();
        crop.name='主视觉取景 · 柔边蒙版';
        extendScene(backdrop,box,left,top,w,h);
        var shade=doc.artLayers.add();
        shade.name='纯黑渐变 · 保留原灯光纹理';
        var black=new SolidColor();
        black.rgb.red=0; black.rgb.green=0; black.rgb.blue=0;
        doc.selection.selectAll();
        try { doc.selection.fill(black); } finally { doc.selection.deselect(); }
        shade.opacity=53;
        shade.move(crop,ElementPlacement.PLACEAFTER);
        if (horizontal) applyGradientMask(doc,shade,left+w*.86,top+h/2,left+w*.24,top+h/2);
        else if (personBelow) applyGradientMask(doc,shade,left+w/2,top+h*.08,left+w/2,top+h*.57);
        else applyGradientMask(doc,shade,left+w/2,top+h*.91,left+w/2,top+h*.39);
        var feather;
        if (horizontal) {
            var tile=w*.26;
            feather=Math.max(5,Math.round(h*.27));
            var scale=Math.max((h+10)/(box.height*.72),(tile+feather*2)/(box.width*.40));
            scale*= (tune.personScale || 100)/100;
            center(crop,scale,left+tile*.48+box.width*.25*scale+w*(tune.personX || 0)/100,
                top+h*.54-box.height*.02*scale+h*(tune.personY || 0)/100);
        } else {
            feather=Math.min(230,Math.max(12,Math.round(h*.13)));
            var photoRatio=Math.max((h*photoEnd+feather*1.1)/(box.height*.92),(w+10)/(box.width*.62));
            photoRatio*= (tune.personScale || 100)/100;
            var photoWidth=box.width*photoRatio, photoHeight=box.height*photoRatio;
            var photoX=Math.min(left+photoWidth/2-7,Math.max(left+w-photoWidth/2+7,left+w/2+box.width*.25*photoRatio));
            var photoY=Math.min(top+photoHeight*.43,Math.max(top+h*photoEnd+feather*.42-photoHeight/2,top+h*photoEnd*.45+box.height*.045*photoRatio));
            if (personBelow) {
                photoY=Math.max(top+h+8-photoHeight/2,top+h*.688+box.height*.035*photoRatio);
            }
            center(crop,photoRatio,photoX+w*(tune.personX || 0)/100,photoY+h*(tune.personY || 0)/100);
        }
        doc.activeLayer=crop;
        addSceneGradientMask(doc,crop,left,top,w,h,horizontal,personBelow);
    }
    function addSceneGradientMask(doc, layer, left, top, w, h, horizontal, personBelow) {
        var pxBox=bounds(layer);
        var x=left+w/2, y=top+h/2;
        var endX=x, endY=y;
        if (horizontal) {
            x=left+w*.17;
            endX=Math.min(left+w*.36,pxBox.left+pxBox.width-6);
        } else if (personBelow) {
            endY=Math.max(top+h*.43,pxBox.top+8);
            y=Math.max(top+h*.57,endY+h*.10);
        } else {
            endY=Math.min(top+h*.78,pxBox.top+pxBox.height-7);
            y=Math.min(top+h*.49,endY-h*.14);
        }
        applyGradientMask(doc,layer,x,y,endX,endY);
    }
    function applyGradientMask(doc,layer,x,y,endX,endY) {
        var id=charIDToTypeID;
        doc.activeLayer=layer;
        var mask=new ActionDescriptor(), channel=new ActionReference();
        mask.putClass(id('Nw  '),id('Chnl'));
        channel.putEnumerated(id('Chnl'),id('Chnl'),id('Msk '));
        mask.putReference(id('At  '),channel);
        mask.putEnumerated(id('Usng'),id('UsrM'),id('RvlA'));
        executeAction(id('Mk  '),mask,DialogModes.NO);
        var select=new ActionDescriptor();
        select.putReference(id('null'),channel);
        executeAction(id('slct'),select,DialogModes.NO);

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
        for (var i=0;i<2;i++) {
            var rgb=new ActionDescriptor(), stop=new ActionDescriptor(), opacity=new ActionDescriptor();
            var value=i ? 0 : 255;
            rgb.putDouble(id('Rd  '),value); rgb.putDouble(id('Grn '),value); rgb.putDouble(id('Bl  '),value);
            stop.putObject(id('Clr '),id('RGBC'),rgb);
            stop.putEnumerated(id('Type'),id('Clry'),id('UsrS'));
            stop.putInteger(id('Lctn'),i*4096);
            stop.putInteger(id('Mdpn'),50);
            colors.putObject(id('Clrt'),stop);
            opacity.putUnitDouble(id('Opct'),id('#Prc'),100);
            opacity.putInteger(id('Lctn'),i*4096);
            opacity.putInteger(id('Mdpn'),50);
            opacities.putObject(id('TrnS'),opacity);
        }
        ramp.putList(id('Clrs'),colors);
        ramp.putList(id('Trns'),opacities);
        grad.putObject(id('Grad'),id('Grdn'),ramp);
        executeAction(id('Grdn'),grad,DialogModes.NO);
        var composite=new ActionReference(), choose=new ActionDescriptor();
        composite.putEnumerated(id('Chnl'),id('Chnl'),id('RGB '));
        choose.putReference(id('null'),composite);
        executeAction(id('slct'),choose,DialogModes.NO);
    }
    function compose(doc, spec, legacy, whiteLogo, blackLogo, portraitCampaign) {
        var w = spec.width, h = spec.height, sw = px(doc.width), sh = px(doc.height);
        var roles = resolve(doc,legacy);
        var layout=layoutFor(spec,portraitCampaign);
        var tune=spec.adjustments || {};
        var portrait = w/h < .85, thin = layout.thin;
        var vertical = portrait && roles.OFFER_VERTICAL;
        var headline = vertical ? roles.OFFER_VERTICAL : roles.OFFER;
        if (spec.onlyOffer && !portraitCampaign && roles.OFFER_ONLY) headline=roles.OFFER_ONLY;
        var privateVersion = legacy && spec.channel==='私域' && w===750 && h===420;
        var split=layout.split;
        var strip = !thin && !spec.onlyOffer && !portraitCampaign;
        show(roles.LOGO,false);
        show(roles.OFFER,headline===roles.OFFER);
        show(roles.OFFER_VERTICAL,headline===roles.OFFER_VERTICAL);
        show(roles.OFFER_ONLY,headline===roles.OFFER_ONLY);
        show(roles.BG,true);
        show(roles.STRIP,strip);
        show(roles.CTA,spec.cta);
        show(roles.SUBTITLE,legacy ? !spec.onlyOffer : layout.subtitle);
        show(roles.DATE,portraitCampaign || !spec.onlyOffer);

        var pad=portraitCampaign && (thin || split) ? Math.ceil(h*.75)+8 : 2;
        if (pad%2) pad++;
        var canvasWidth = Math.max(sw+2,w+pad,legacy?2400:0);
        var canvasHeight = Math.max(sh+2,h+pad,legacy?2400:0);
        doc.resizeCanvas(unit(canvasWidth),unit(canvasHeight),AnchorPosition.MIDDLECENTER);
        var cx = canvasWidth/2, cy = canvasHeight/2;
        var left = cx-w/2, top = cy-h/2;
        var background = bounds(roles.BG);
        var backgroundScale = legacy ? Math.max(w/sw,h/sh) : Math.max((w+4)/background.width,(h+4)/background.height);
        if (portraitCampaign && !split && !thin) backgroundScale=Math.max(backgroundScale,(h+4)/(background.height*.90));
        if (legacy) {
            position(roles.BG,backgroundScale,cx,cy,cx,cy);
            position(roles.backup,backgroundScale,cx,cy,cx,cy);
        } else if (portraitCampaign && (thin || split)) {
            blendScene(doc,roles.BG,left,top,w,h,layout.photoEnd,thin,layout.personBelow,tune);
        } else {
            var bgX=cx, bgY=cy;
            if (portraitCampaign && tune.personScale) {
                backgroundScale=Math.max((w+4)/background.width,(h+4)/background.height,
                    backgroundScale*tune.personScale/100);
            }
            if (portraitCampaign) {
                var horizontalSlack=Math.max(0,(background.width*backgroundScale-w)/2-2);
                var shift=thin ? 0 : sw*(layout.side?.065:.045)*backgroundScale;
                bgX+=Math.min(horizontalSlack,Math.max(-horizontalSlack,shift+w*(tune.personX || 0)/100));
                var verticalSlack=Math.max(0,(background.height*backgroundScale-h)/2-2);
                var verticalShift=-background.height*backgroundScale*.022+h*(tune.personY || 0)/100;
                bgY+=Math.min(verticalSlack,Math.max(-verticalSlack,verticalShift));
            }
            center(roles.BG,backgroundScale,bgX,bgY);
        }
        if (strip && roles.STRIP) {
            var stripBounds = bounds(roles.STRIP);
            var stripScale = privateVersion ? .5 : w/stripBounds.width;
            center(roles.STRIP,stripScale,cx,top+stripBounds.height*stripScale/2);
        }
        if (legacy) {
            var offerWidth = vertical?770:1340;
            var offerHeight = vertical?400:315;
            var scale = Math.min(w*(thin&&spec.logo?.67:.82)/offerWidth,h*(thin?.75:.43)/offerHeight);
            var offerX = thin&&spec.logo ? left+w*.59 : cx;
            var offerY = top+h*(spec.onlyOffer?(spec.cta?.43:.51):(spec.cta?.47:.49));
            if (privateVersion) {
                scale = .46;
                offerY = cy+8+(-51-10)*scale;
            }
            var headlineScale=scale*(tune.offerScale || 100)/100;
            var copyX=w*(tune.copyX || 0)/100, copyY=h*(tune.copyY || 0)/100;
            position(headline,headlineScale,cx,cy+(vertical?-69:-51),offerX+copyX,offerY+copyY);
            var half = offerHeight*headlineScale/2;
            if (!spec.onlyOffer && roles.SUBTITLE) {
                var subtitleY = privateVersion ? cy+8+(-267.5-10)*scale : offerY-half-57*scale;
                center(roles.SUBTITLE,scale,cx+copyX,subtitleY+copyY);
            }
            if (!spec.onlyOffer && roles.DATE) {
                var dateY = privateVersion ? cy+8+(165.5-10)*scale : offerY+half+65*scale;
                center(roles.DATE,scale,cx+copyX,dateY+copyY);
            }
            if (spec.cta) {
                var ctaBox = bounds(roles.CTA);
                var ctaScale = portrait && w<=160 ? w*.48/ctaBox.width : scale;
                var ctaY = privateVersion ? cy+8+(271-10)*scale :
                    offerY+half+(portrait&&w<=160 ? 24 : (spec.onlyOffer?98:173)*scale);
                center(roles.CTA,ctaScale,cx+copyX,ctaY+copyY);
            }
        } else {
            composeNamed(roles,headline,spec,strip,left,top,layout);
        }
        doc.resizeCanvas(unit(w),unit(h),AnchorPosition.MIDDLECENTER);
        if (!spec.logo) return null;
        var logoWidth = w*.125;
        if (w<350) logoWidth = w*(portrait?.43:.24);
        if (thin) logoWidth = w*.137;
        var logoX = portrait?(w-logoWidth)/2:w*.048;
        var stripHeight = strip&&roles.STRIP ? bounds(roles.STRIP).height : 0;
        var logoY = Math.max(h*.055,stripHeight ? stripHeight+7 : 0);
        if (thin) logoY = (h-logoWidth*.242)/2;
        if (thin && portraitCampaign) { logoWidth=w*.095; logoX=w*.965-logoWidth; logoY=h*.12; }
        if (portraitCampaign && !thin) { logoX=w*.95-logoWidth; logoY=h*.055; }
        if (layout.personBelow) { logoX=(w-logoWidth)/2; logoY=h*.035; }
        if (privateVersion) logoY = 34;
        return addLogo(doc,logoWidth,logoX,logoY,whiteLogo,blackLogo);
    }
    function report(item) {
        var file = File(config.progress);
        file.encoding='UTF-8';
        if (!file.open('a')) throw Error('无法写入进度记录');
        try { file.writeln(item); } finally { file.close(); }
    }
    var units=app.preferences.rulerUnits, dialogs=app.displayDialogs;
    var source, whiteLogo, blackLogo, former, compatibility=app.preferences.maximizeCompatibility;
    if (app.documents.length) former=app.activeDocument;
    try {
        app.preferences.rulerUnits=Units.PIXELS;
        app.preferences.maximizeCompatibility=QueryStateType.ALWAYS;
        app.displayDialogs=DialogModes.NO;
        source=app.open(File(config.source));
        if (source.mode!==DocumentMode.RGB || source.bitsPerChannel!==BitsPerChannelType.EIGHT) {
            throw Error('请提供 8 位 RGB 主稿。');
        }
        if (config.originalPreview && !File(config.originalPreview).exists) {
            var preview=source.duplicate('原稿校对预览',true);
            try {
                var edge=Math.max(px(preview.width),px(preview.height));
                if (edge>1400) {
                    if (px(preview.width)>=px(preview.height)) preview.resizeImage(unit(1400));
                    else preview.resizeImage(undefined,unit(1400));
                }
                preview.saveAs(File(config.originalPreview),new PNGSaveOptions(),true,Extension.LOWERCASE);
            } finally { preview.close(SaveOptions.DONOTSAVECHANGES); }
            app.activeDocument=source;
        }
        var legacy=hasLegacyStructure(source);
        var portraitCampaign=!legacy && (normalizePortraitCampaign(source) || normalizeGroupedCampaign(source));
        var masterRoles=resolve(source,legacy);
        for (var j=0;j<config.specs.length;j++) {
            if (!config.specs[j].preserve_source_elements && config.specs[j].cta && !masterRoles.CTA) {
                throw Error('所选渠道需要按钮。请在主稿提供独立 CTA 顶层图层或组，或改选无需按钮的渠道。');
            }
        }
        whiteLogo=app.open(File(config.whiteLogo));
        blackLogo=app.open(File(config.blackLogo));
        for (var i=0;i<config.specs.length;i++) {
            var spec=config.specs[i];
            if (spec.preserve_source_elements) {
                spec.cta=Boolean(masterRoles.CTA && masterRoles.CTA.visible);
                spec.logo=Boolean(masterRoles.LOGO && masterRoles.LOGO.visible);
            }
            var folder=Folder(config.output+'/'+spec.channel);
            if (!folder.exists && !folder.create()) throw Error('无法创建输出目录：'+spec.channel);
            app.activeDocument=source;
            var documentCopy=source.duplicate(spec.stem);
            try {
                var color=compose(documentCopy,spec,legacy,whiteLogo,blackLogo,portraitCampaign);
                var psd=new PhotoshopSaveOptions();
                psd.layers=true;
                psd.embedColorProfile=true;
                documentCopy.saveAs(File(folder+'/'+spec.stem+'.psd'),psd,true,Extension.LOWERCASE);
                var formats=[spec.format==='webp' ? 'png' : spec.format];
                var seen={}; seen[formats[0]]=true;
                var delivery=spec.delivery || [];
                for (var f=0;f<delivery.length;f++) {
                    if (delivery[f]==='psd') continue;
                    var nativeFormat=delivery[f]==='webp' ? 'png' : delivery[f];
                    if (!seen[nativeFormat]) { formats.push(nativeFormat); seen[nativeFormat]=true; }
                }
                for (var k=0;k<formats.length;k++) {
                    var format=formats[k], options;
                    if (format==='jpg') { options=new JPEGSaveOptions(); options.quality=12; }
                    else options=new PNGSaveOptions();
                    documentCopy.saveAs(File(folder+'/'+spec.stem+'.'+format),options,true,Extension.LOWERCASE);
                }
                report(spec.stem+'\t'+(color||'none')+(portraitCampaign?'|person':''));
            } finally { documentCopy.close(SaveOptions.DONOTSAVECHANGES); }
        }
    } catch (error) {
        report('ERROR\t'+String(error).replace(/[\r\n]+/g,' ')+' (行 '+error.line+')');
        throw error;
    } finally {
        if (blackLogo) blackLogo.close(SaveOptions.DONOTSAVECHANGES);
        if (whiteLogo) whiteLogo.close(SaveOptions.DONOTSAVECHANGES);
        if (source) source.close(SaveOptions.DONOTSAVECHANGES);
        if (former) app.activeDocument=former;
        app.preferences.rulerUnits=units;
        app.preferences.maximizeCompatibility=compatibility;
        app.displayDialogs=dialogs;
    }
    return 'OK';
}());
