/** Validate a test fixture or DOM query result before using its concrete element API. */
export function requireTestElement<T extends Element>(element: Element | null | undefined, elementType: { new(): T; readonly name: string }): T {
  if (!(element instanceof elementType)) {
    throw new Error(`Expected ${elementType.name} in the test fixture.`);
  }

  return element;
}

/** Keep an absent query result absent while checking the type of any element that exists. */
export function optionalTestElement<T extends Element>(element: Element | null | undefined, elementType: { new(): T; readonly name: string }): T | null | undefined {
  if (element === null) return null;

  if (element === undefined) return undefined;

  return requireTestElement(element, elementType);
}

/** Query a fixture and check each element before exposing its concrete DOM API. */
export function queryTestElements<T extends Element>(root: Element, selector: string, elementType: { new(): T; readonly name: string }): T[] {
  const elements = requireTestElement(root, HTMLElement).querySelectorAll(selector);

  return Array.from(elements, element => requireTestElement(element, elementType));
}

/** Dispatch an input event on a detached control so its target is a real input element. */
export function createTestInputEvent(value: string): Event {
  const input = document.createElement('input');
  input.value = value;
  const event = new Event('input', { bubbles: true });
  input.dispatchEvent(event);

  return event;
}
