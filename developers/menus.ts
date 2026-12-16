import { ComponentRef, createComponent, provideZonelessChangeDetection } from '@angular/core';
import { MatIconRegistry } from '@angular/material/icon';
import { createApplication } from '@angular/platform-browser';
import { CompactSelectComponent } from '../src/app/components/shared/compact-select/compact-select.component';
import { AppHapticsService } from '../src/app/services/app.haptics.service';

// The portal owns the field values and replaces the parameter form on each query change.
// Mount only the shared menu, releasing its view and overlay when a field is removed.
export async function registerMenus() {
  const app = await createApplication({ providers: [provideZonelessChangeDetection()] });
  app.injector.get(MatIconRegistry).setDefaultFontSetClass('material-symbols-rounded');
  const haptics = app.injector.get(AppHapticsService);

  class PortalChoice extends HTMLElement {
    static observedAttributes = ['data-value'];
    private menu?: ComponentRef<CompactSelectComponent>;

    connectedCallback() {
      const options = Array.from(this.querySelectorAll<HTMLElement>('[data-option]'), option => ({
        value: option.dataset.option,
        label: option.textContent,
      }));

      const menu = createComponent(CompactSelectComponent, { hostElement: this, environmentInjector: app.injector });
      this.menu = menu;
      menu.setInput('label', this.dataset.label);
      menu.setInput('hideLabel', this.hasAttribute('data-hide-label'));
      menu.setInput('options', options);
      menu.setInput('value', this.dataset.value);
      menu.instance.selectionChange.subscribe(value => {
        if (value === null) return;

        this.dataset.value = value;
        haptics.selection();
        this.dispatchEvent(new Event('change', { bubbles: true }));
      });

      app.attachView(menu.hostView);
      menu.changeDetectorRef.detectChanges();
    }

    attributeChangedCallback() {
      this.menu?.setInput('value', this.dataset.value);
    }

    disconnectedCallback() {
      this.menu?.destroy();
      this.menu = undefined;
    }
  }

  customElements.define('qs-choice', PortalChoice);
}
