import { getLocaleID } from "../utils/locale";
import { convertSelectedAttachments } from "./ocr";

function isPdfAttachment(item: Zotero.Item): boolean {
  return item.isAttachment() && item.isPDFAttachment();
}

/**
 * Register the "Convert PDF to Markdown" item in the library item context
 * menu. Visible only when the selection contains PDF attachments.
 */
export function registerItemMenu(): void {
  const menuIcon = `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`;
  Zotero.MenuManager.registerMenu({
    menuID: `${addon.data.config.addonRef}-itemmenu-convert-pdf`,
    pluginID: addon.data.config.addonID,
    target: "main/library/item",
    menus: [
      {
        menuType: "menuitem",
        l10nID: getLocaleID("menuitem-convert-pdf"),
        icon: menuIcon,
        onShowing: (_event, context) => {
          const items = context.items ?? [];
          context.setVisible(items.some(isPdfAttachment));
        },
        onCommand: (_event, context) => {
          const items = (context.items ?? []).filter(isPdfAttachment);
          if (items.length) {
            void convertSelectedAttachments(items);
          }
        },
      },
    ],
  });
}
