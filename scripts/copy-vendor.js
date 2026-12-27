'use strict';
const fs = require('node:fs');
const path = require('node:path');
const srcRoot = path.resolve(__dirname, '..', 'node_modules');
const dstDir = path.resolve(__dirname, '..', 'public', 'vendor');
function ensureDir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}
ensureDir(dstDir);
// Copy lucide minified UMD
const lucideSrc = path.join(srcRoot, 'lucide', 'dist', 'umd', 'lucide.min.js');
const lucideDst = path.join(dstDir, 'lucide.min.js');
if (fs.existsSync(lucideSrc)) {
  fs.copyFileSync(lucideSrc, lucideDst);
  console.log('Copied lucide minified UMD');
} else {
  const lucideSrc2 = path.join(srcRoot, 'lucide', 'dist', 'umd', 'lucide.js');
  if (fs.existsSync(lucideSrc2)) {
    fs.copyFileSync(lucideSrc2, lucideDst.replace('.min.js', '.js'));
    console.log('Copied lucide (non-min)');
  } else {
    console.warn('lucide source not found');
  }
}
// Copy the locally installed Chart.js UMD bundle used by the UI.
const chartSrc = path.join(srcRoot, 'chart.js', 'dist', 'chart.umd.js');
const chartMinDst = path.join(dstDir, 'chart.umd.min.js');
if (fs.existsSync(chartSrc)) {
  fs.copyFileSync(chartSrc, chartMinDst);
  console.log('Copied chart.js UMD');
} else {
  console.warn('chart.js UMD source not found');
}
console.log('copy-vendor completed');
