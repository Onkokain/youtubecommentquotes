// content.js - YouTube-only comment replacer using a local quotes.json file
// - Loads quotes from quotes.json shipped with the extension
// - Caches them in memory and serves without repeating until all quotes are used
// - Replaces each #content-text with a random quote and stores the original text
// - Uses MutationObserver to handle dynamically loaded comments (infinite scroll)

(() => {
  // ---------- Configuration ----------
  const QUOTES_FILE = 'quotes.json'; // must be in the extension folder
  const PREFETCH_COUNT = 0; // 0 = don't trim (keeps all loaded quotes)
  const MIN_COMMENT_LENGTH = 1; // allow emoji-only comments
  const COMMENT_TEXT_SELECTOR = '#content-text';

  // Fallback quotes (used if local file missing or invalid)
  const FALLBACK_QUOTES = [
    "DOES NOT WORK!!!!!!!"
  ];

  // ---------- In-memory state ----------
  let allQuotes = [];    // canonical list (strings)
  let quotesQueue = [];  // shuffled working queue (pop from here)
  let lastGivenQuote = null;

  // ---------- Utilities ----------
  function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [array[i], array[j]] = [array[j], array[i]];
    }
  }

  function refillQueueAvoidImmediateRepeat() {
    // Create a fresh shuffled copy of allQuotes
    quotesQueue = allQuotes.slice();
    shuffleArray(quotesQueue);

    // If the first would equal lastGivenQuote and there is >1 quote, swap it
    if (lastGivenQuote && quotesQueue.length > 1 && quotesQueue[quotesQueue.length - 1] === lastGivenQuote) {
      // Since we pop from end, check last element for equality
      // If equal, swap with a random earlier element
      const swapIdx = Math.floor(Math.random() * (quotesQueue.length - 1));
      [quotesQueue[quotesQueue.length - 1], quotesQueue[swapIdx]] = [quotesQueue[swapIdx], quotesQueue[quotesQueue.length - 1]];
    }
  }

  function getNextQuote() {
    // Ensure queue is available
    if (!quotesQueue || quotesQueue.length === 0) {
      refillQueueAvoidImmediateRepeat();
      // If still empty (no quotes loaded), fallback
      if (!quotesQueue || quotesQueue.length === 0) {
        return FALLBACK_QUOTES[Math.floor(Math.random() * FALLBACK_QUOTES.length)];
      }
    }
    // Pop from the end for efficiency
    const q = quotesQueue.pop();
    lastGivenQuote = q;
    // If queue emptied, we pre-refill asynchronously so future calls won't block heavy operations
    if (quotesQueue.length === 0) {
      // refill in the background but avoid blocking
      setTimeout(() => {
        refillQueueAvoidImmediateRepeat();
      }, 50);
    }
    return q;
  }

  // ---------- Load quotes from local file ----------
  async function loadLocalQuotes() {
  try {
    const url = chrome.runtime.getURL(QUOTES_FILE);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('Could not fetch local quotes file');
    const data = await resp.json();

    if (!Array.isArray(data)) throw new Error('quotes.json is not an array');

    // Map objects { quote, author } to strings "quote — author"
    const parsed = data.map(item => {
      if (!item) return null;
      if (typeof item === 'string') return item.trim();
      if (typeof item.quote === 'string') {
        const q = item.quote.trim();
        const a = (item.author || '').trim();
        return a ? `${q} — ${a}` : q;
      }
      return null;
    }).filter(Boolean);

    if (parsed.length === 0) throw new Error('No usable quotes in file');

    allQuotes = parsed;
    refillQueueAvoidImmediateRepeat();
    console.info(`Loaded ${allQuotes.length} quotes from ${QUOTES_FILE}`);
  } catch (err) {
    console.warn('Failed to load local quotes, using fallback list:', err);
    allQuotes = FALLBACK_QUOTES.slice();
    refillQueueAvoidImmediateRepeat();
  }
}

  // ---------- Replace logic ----------
  async function replaceCommentText(textEl) {
    if (!textEl) return;
    if (textEl.dataset.replacedByQuotes) return;
    if (textEl.isContentEditable) return;

    const raw = (textEl.innerText || textEl.textContent || '').trim();
    if (!raw) return;
    // minimal length check (counts codepoints; allows emoji)
    if (raw.length < MIN_COMMENT_LENGTH) return;

    if (!textEl.dataset.originalText) {
      textEl.dataset.originalText = raw;
    }

    try {
      const quote = getNextQuote();
      // Clear everything inside and set plain text (safer for emojis/children)
      // Using textContent replaces inline emoji nodes with plain text representation (fine for our use)
      textEl.textContent = quote;
      textEl.dataset.replacedByQuotes = '1';
    } catch (err) {
      console.error('Failed to replace comment text with quote:', err);
    }
  }

  function replaceAllVisibleComments(root = document) {
    const els = root.querySelectorAll(COMMENT_TEXT_SELECTOR);
    if (!els || els.length === 0) return;

    const arr = Array.from(els).filter(el => !el.dataset.replacedByQuotes);
    if (!arr.length) return;

    const BATCH_SIZE = 8;
    let idx = 0;

    function processBatch() {
      const batch = arr.slice(idx, idx + BATCH_SIZE);
      idx += BATCH_SIZE;
      const promises = batch.map(el => replaceCommentText(el));
      Promise.allSettled(promises).then(() => {
        if (idx < arr.length) {
          setTimeout(processBatch, 80);
        }
      });
    }
    processBatch();
  }

  // ---------- Restore originals ----------
  function restoreAll(root = document) {
    const replaced = root.querySelectorAll('[data-replaced-by-quotes="1"]');
    replaced.forEach(el => {
      const orig = el.dataset.originalText;
      if (orig) {
        try {
          el.textContent = orig;
          el.removeAttribute('data-replaced-by-quotes');
          el.removeAttribute('data-original-text');
        } catch (e) {
          // ignore
        }
      }
    });
  }

  // ---------- Mutation Observer ----------
  const observer = new MutationObserver(mutations => {
    const rootsToScan = new Set();
    for (const m of mutations) {
      if (m.addedNodes && m.addedNodes.length) {
        m.addedNodes.forEach(node => {
          if (node.nodeType === 1) {
            try {
              if (node.matches && node.matches(COMMENT_TEXT_SELECTOR)) {
                rootsToScan.add(node);
              } else {
                const found = node.querySelector && node.querySelector(COMMENT_TEXT_SELECTOR);
                if (found) rootsToScan.add(node);
              }
            } catch (e) {
              // ignore query errors
            }
          }
        });
      }
    }
    if (rootsToScan.size > 0) {
      rootsToScan.forEach(r => replaceAllVisibleComments(r));
    }
  });

  function startObserving() {
    const target = document.body;
    if (!target) {
      document.addEventListener('DOMContentLoaded', () => {
        observer.observe(document.body, { childList: true, subtree: true });
      });
      return;
    }
    observer.observe(target, { childList: true, subtree: true });
  }

  // ---------- Initialize ----------
  async function init() {
    await loadLocalQuotes(); // load local quotes first
    // Give YouTube a moment to render comments, then replace visible ones
    setTimeout(() => replaceAllVisibleComments(document), 700);
    startObserving();
  }

  // Debug helpers
  window.__ytQuoter_replaceNow = () => replaceAllVisibleComments(document);
  window.__ytQuoter_restore = () => restoreAll(document);
  window.__ytQuoter_reloadQuotes = async () => {
    // Force reload quotes from local file and reset queue
    await loadLocalQuotes();
  };

  // Start
  try {
    init();
  } catch (e) {
    console.error('yt-comment-quoter init error:', e);
  }
})();
