export function appendWorkCardsInPlace(options = {}) {
  const {
    activateImages = () => {},
    container,
    createCard,
    items = []
  } = options;
  if (!container || typeof createCard !== "function") return { added: 0, reordered: false };

  const visible = Array.isArray(items) ? items : [];
  const renderedCards = [...container.querySelectorAll(".work-card")];
  const appendedCount = stableAppendCount(renderedCards, visible);
  const newImages = [];

  if (appendedCount !== null) {
    const fragment = container.ownerDocument.createDocumentFragment();
    for (let index = renderedCards.length; index < visible.length; index += 1) {
      fragment.append(createTrackedCard(visible[index], index, createCard, newImages));
    }
    container.append(fragment);
    activateImages(newImages);
    return { added: appendedCount, reordered: false };
  }

  const cardById = new Map(renderedCards.map((card) => [cardId(card), card]));
  const visibleIds = visible.map(workId);
  const added = visibleIds.filter((id) => !cardById.has(id)).length;
  const desiredIds = new Set(visibleIds);
  const viewport = container.ownerDocument.defaultView;
  const focused = container.ownerDocument.activeElement;
  const anchor = findScrollAnchor(renderedCards, desiredIds, viewport);
  const anchorTop = anchor?.getBoundingClientRect().top;
  // Remove departed members first. Using one as the insertion point would
  // detach and reinsert every following card, including the focused one.
  let reference = null;
  for (const card of renderedCards) {
    if (!desiredIds.has(cardId(card))) card.remove();
    else reference ??= card;
  }

  for (let index = 0; index < visible.length; index += 1) {
    const id = visibleIds[index];
    const card = cardById.get(id) || createTrackedCard(visible[index], index, createCard, newImages);
    updatePendingCoverIndex(card, index);
    if (card === reference) {
      reference = nextWorkCard(reference);
    } else if (reference && card.parentNode === container && container.moveBefore) {
      container.moveBefore(card, reference);
    } else if (reference) {
      container.insertBefore(card, reference);
    } else {
      container.append(card);
    }
  }

  // Older WebViews use insertBefore, which can blur a moved control.
  if (focused && container.ownerDocument.activeElement === container.ownerDocument.body && container.contains(focused)) {
    focused.focus({ preventScroll: true });
  }
  activateImages(newImages);
  restoreScrollAnchor(anchor, anchorTop, viewport);
  return { added, reordered: true };
}

export function workServerMoreState(state = {}) {
  return {
    hasSearchServerMore: state.activeView === "search" && (state.searchHasMore ?? state.works.length < state.searchTotal),
    hasPersonServerMore: Boolean(state.activeView === "people" && state.selectedPersonId && (state.personWorksHasMore ?? state.works.length < state.personWorksTotal)),
    hasCodePrefixServerMore: Boolean(state.activeView === "codes" && state.selectedCodePrefix && (state.codePrefixHasMore ?? state.works.length < state.codePrefixTotal)),
    hasRankingServerMore: state.activeView === "rankings" && (state.rankingHasMore ?? state.works.length < state.rankingTotal),
    hasCollectionServerMore: ["favorites", "history"].includes(state.activeView) && (state.collectionHasMore ?? state.works.length < state.collectionTotal),
    hasVrServerMore: state.activeView === "vr" && (state.vrHasMore ?? state.works.length < state.vrTotal),
    hasStudioServerMore: Boolean(state.activeView === "studios" && state.selectedStudio && (state.studioWorksHasMore ?? state.works.length < state.studioWorksTotal))
  };
}

function stableAppendCount(renderedCards, visible) {
  const prefixLength = renderedCards.length;
  if (prefixLength > visible.length) return null;
  const tailCounts = new Map();
  let added = 0;
  for (let index = prefixLength; index < visible.length; index += 1) {
    if (!(index in visible)) continue;
    const id = workId(visible[index]);
    tailCounts.set(id, (tailCounts.get(id) || 0) + 1);
    added += 1;
  }
  // Count every occurrence of a new ID and remove all occurrences of mounted IDs.
  for (let index = 0; index < prefixLength; index += 1) {
    const id = cardId(renderedCards[index]);
    if (!(index in visible) || id !== workId(visible[index])) return null;
    const overlap = tailCounts.get(id);
    if (overlap) {
      added -= overlap;
      tailCounts.delete(id);
    }
  }
  return added;
}

function workId(item) {
  return String(item?.id ?? "");
}

function createTrackedCard(item, index, createCard, newImages) {
  const card = createCard(item, index);
  const image = card.querySelector("img.progressive-cover-image[data-src]");
  if (image) newImages.push(image);
  return card;
}

function cardId(card) {
  return String(card?.dataset?.workId || "");
}

function nextWorkCard(card) {
  let next = card?.nextElementSibling || null;
  while (next && !next.classList.contains("work-card")) next = next.nextElementSibling;
  return next;
}

function updatePendingCoverIndex(card, index) {
  const image = card.querySelector("img.progressive-cover-image[data-src]");
  if (image && image.dataset.coverIndex !== String(index)) image.dataset.coverIndex = String(index);
}

function findScrollAnchor(cards, desiredIds, viewport) {
  const viewportHeight = Number(viewport?.innerHeight || 0);
  const retained = cards.filter((card) => desiredIds.has(cardId(card)));
  return retained.find((card) => {
    const rect = card.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < viewportHeight;
  }) || retained.find((card) => card.getBoundingClientRect().bottom > 0) || retained[0] || null;
}

function restoreScrollAnchor(anchor, anchorTop, viewport) {
  if (!anchor?.isConnected || !Number.isFinite(anchorTop) || !viewport) return;
  const delta = anchor.getBoundingClientRect().top - anchorTop;
  if (Math.abs(delta) < 0.5) return;
  viewport.scrollTo({ top: Math.max(0, Number(viewport.scrollY || 0) + delta), left: 0, behavior: "auto" });
}
