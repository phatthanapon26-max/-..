'use strict';
const fs=require('node:fs'),path=require('node:path');
fs.mkdirSync('archive-dist/vendor/fonts',{recursive:true});
for(const [source,target] of [['archive-2569.html','index.html'],['archive-2569.css','archive-2569.css'],['archive-2569.js','archive-2569.js'],['brand-icon.png','brand-icon.png'],['deploy-config.js','deploy-config.js'],['vendor/supabase.js','vendor/supabase.js'],['vendor/fonts/Sarabun-Regular.ttf','vendor/fonts/Sarabun-Regular.ttf'],['vendor/fonts/Sarabun-OFL.txt','vendor/fonts/Sarabun-OFL.txt'],['freshy-app-sw.js','freshy-app-sw.js']])fs.copyFileSync(source,path.join('archive-dist',target));
// Old PWA and legacy direct URLs now show the closure page, not the writable V89 application.
for(const target of ['freshy-water-standalone.html','preview.html','document.html','freshy-water/index.html','freshy-water/freshy-water-standalone.html']){const out=path.join('archive-dist',target);fs.mkdirSync(path.dirname(out),{recursive:true});fs.copyFileSync('archive-2569.html',out)};
