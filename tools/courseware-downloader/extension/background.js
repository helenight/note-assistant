chrome.action.onClicked.addListener(async (tab) => {
  const query = new URLSearchParams({ tab: String(tab.id), window: String(tab.windowId) });
  await chrome.tabs.create({ url: chrome.runtime.getURL('panel.html') + '?' + query });
});
