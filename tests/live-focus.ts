import { expect, type Locator, type Page } from "@playwright/test";

type WithNavigation = { navigation: { currentEntry: { key: string } } };

export function historyEntry(page: Page): Promise<string> {
    return page.evaluate(
        () => (window as unknown as WithNavigation).navigation.currentEntry.key,
    );
}

export async function expectFocusStays(locator: Locator, entry: string) {
    await expect.poll(() => historyEntry(locator.page())).toBe(entry);
    await expect(locator).toBeFocused();
    const stayed = await locator.evaluate(async (element) => {
        for (let frame = 0; frame < 2; frame++) {
            await new Promise(requestAnimationFrame);
        }
        return document.activeElement === element;
    });
    expect(stayed, "focus stays where it returned").toBe(true);
}
