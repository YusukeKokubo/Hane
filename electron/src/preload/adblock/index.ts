// セッションの preload。ページの main world には何も渡さず（隔離された world で動く）、
// 隠した要素の CSS を当てることと、⌥右クリックで要素を選ぶことだけをする。
import { ipcRenderer, webFrame } from 'electron';
import { startPicker } from './picker.ts';

void ipcRenderer.invoke('hane:hidden-css', location.href).then((css: string) => {
  if (css) webFrame.insertCSS(css);
});

startPicker((selector) => ipcRenderer.send('hane:hide-element', selector));
