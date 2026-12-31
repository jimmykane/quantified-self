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
