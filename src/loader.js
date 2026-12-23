// 依序載入模型和資料檔，回報進度。單機開檔時改用 script 標籤，不需要伺服器。
(function (root) {
  'use strict';
  function tag(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = false;
      s.onload = resolve;
      s.onerror = () => reject(new Error(src));
      document.head.appendChild(s);
    });
  }

  /** parts: [路徑, 解壓後的位元組數]，onProgress 收到 0 到 100 */
  root.loadParts = async function (parts, onProgress) {
    const total = parts.reduce((n, p) => n + p[1], 0);
    let done = 0;
    if (location.protocol === 'file:' || !root.ReadableStream) {
      await Promise.all(parts.map(([src, size]) => tag(src).then(() => { done += size; onProgress(Math.round(100 * done / total)); })));
      return;
    }
    const texts = await Promise.all(parts.map(async ([src]) => {
      const res = await fetch(src);
      if (!res.ok) throw new Error(src);
      const reader = res.body.getReader(), decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        text += decoder.decode(value, { stream: true });
        done += value.length;
        onProgress(Math.min(99, Math.round(100 * done / total)));
      }
      return text + decoder.decode();
    }));
    for (const text of texts) {
      const s = document.createElement('script');
      s.text = text;
      document.head.appendChild(s);
    }
    onProgress(100);
  };
})(window);
