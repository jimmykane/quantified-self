import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { RouterTestingModule } from '@angular/router/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { beforeEach, describe, expect, it } from 'vitest';
import { HelpPageComponent } from './help-page.component';
import { HELP_ACTIONS, HELP_SECTIONS } from '../../shared/help.content';
import { MarkdownPipe } from '../../helpers/markdown.pipe';
import { AppHapticsService } from '../../services/app.haptics.service';
import { SessionPresentationService } from '../../services/session-presentation.service';
import { routes } from '../../app.routing.module';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

describe('HelpPageComponent', () => {
  const ready = signal(false);
  let component: HelpPageComponent;
  let fixture: ComponentFixture<HelpPageComponent>;
  let haptics: { selection: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    ready.set(false);
    window.history.replaceState(null, '', '/help');
    haptics = { selection: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [HelpPageComponent, RouterTestingModule.withRoutes([]), NoopAnimationsModule],
      providers: [
        { provide: AppHapticsService, useValue: haptics },
        { provide: SessionPresentationService, useValue: { ready } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HelpPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('keeps the Help search mounted when switching between the guest and compact signed-in headers', () => {
    const page: HTMLElement = fixture.nativeElement;
    const search = page.querySelector('input[type="search"]');

    ready.set(true);
    fixture.detectChanges();
    expect(page.querySelector('.qs-workspace-page app-page-header h1')?.textContent).toBe('How can we help?');
    expect(page.querySelector('.hero-subtitle')).toBeNull();
    expect(page.querySelector('input[type="search"]')).toBe(search);

    ready.set(false);
    fixture.detectChanges();
    expect(page.querySelector('.hero-title')).toBeTruthy();
    expect(page.querySelector('input[type="search"]')).toBe(search);
  });

  it('renders every topic as a shareable link and leaves initialization silent', () => {
    for (const section of HELP_SECTIONS) {
      expect(fixture.nativeElement.querySelector(`a.topic-card[href="/help#${section.id}"]`)?.textContent).toContain(section.title);
    }

    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('gives article selection feedback once while leaving repeated and modified clicks silent', () => {
    component.openSection('getting-started', new MouseEvent('click', { ctrlKey: true }));
    expect(component.isArticleOpen()).toBe(false);
    expect(window.location.hash).toBe('');
    expect(haptics.selection).not.toHaveBeenCalled();
    component.openSection('getting-started');
    component.openSection('getting-started');
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it('renders the public billing login link with feedback only for an ordinary link activation', async () => {
    component.openSection('plans-and-billing');
    await vi.waitFor(() => expect(component.renderedSectionContent()['plans-and-billing']).toBeTruthy());
    fixture.detectChanges();
    haptics.selection.mockClear();
    const copy = requireTestElement(fixture.nativeElement.querySelector('.section-copy'), HTMLElement);
    const link = optionalTestElement(copy.querySelector('a[href="https://billing.stripe.com/p/login/3cI7sLf5ObXy84o8OqcIE00"]'), HTMLAnchorElement);
    expect(link?.textContent).toBe('open the Stripe billing portal');
    expect(copy.querySelector('a[href="/subscriptions"]')).toBeTruthy();
    expect(haptics.selection).not.toHaveBeenCalled();
    // Cancel navigation after the article's click handler, without opening Stripe.
    fixture.nativeElement.addEventListener('click', (event: MouseEvent) => event.preventDefault());
    copy.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    expect(haptics.selection).not.toHaveBeenCalled();
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it('keeps public article HTML and navigation stable through a change-detection pass', async () => {
    await vi.waitFor(() => expect(component.renderedSectionContent()['activity-calendar']).toBeTruthy());
    component.openSection('activity-calendar'); fixture.detectChanges();
    const sections = component.sections();
    const rendered = component.renderedSectionContent();
    const transform = vi.spyOn(fixture.debugElement.injector.get(MarkdownPipe), 'transform');
    expect(component.sections()).toBe(sections);
    expect(component.renderedSectionContent()).toBe(rendered);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(transform).not.toHaveBeenCalled();
    expect(component.selectedSectionId()).toBe('activity-calendar');
    expect(window.location.hash).toBe('#activity-calendar');
  });

  it('keeps planning topics, search, links and articles available publicly', async () => {
    component.openSection('training-plans'); fixture.detectChanges();
    expect(component.isArticleOpen()).toBe(true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.isArticleOpen()).toBe(true);
    expect(component.sections().some(section => section.id === 'training-plans')).toBe(true);
    component.onSearchQueryChange('training plans'); fixture.detectChanges();
    expect(component.searchResults().some(section => section.id === 'training-plans')).toBe(true);
    component.openSection('getting-started');
    await vi.waitFor(() => expect(component.renderedSectionContent()['getting-started']).toBeTruthy());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a[href*="training/plans"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('a[href*="#training-plans"]')).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('Training');
    component.openSection('activity-calendar'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Planned workouts');
    expect(fixture.nativeElement.textContent).toContain('Plan color');
  });

  it('renders the planning hash on an initial public visit', async () => {
    window.history.replaceState(null, '', '/help#training-plans');
    const otherFixture = TestBed.createComponent(HelpPageComponent);
    otherFixture.detectChanges(); await otherFixture.whenStable();
    expect(otherFixture.componentInstance.selectedSectionId()).toBe('training-plans');
    expect(otherFixture.componentInstance.isArticleOpen()).toBe(true);
    otherFixture.destroy();
  });

  it('renders the documentation home with every topic and quick action', () => {
    const title = fixture.debugElement.query(By.css('.hero-title'))?.nativeElement as HTMLElement | undefined;
    expect(title?.textContent).toContain('How can we help?');

    const topicCards = fixture.debugElement.queryAll(By.css('.topic-card'));
    expect(topicCards).toHaveLength(HELP_SECTIONS.length);

    HELP_SECTIONS.forEach(section => {
      expect(topicCards.some(card => card.nativeElement.textContent.includes(section.title))).toBe(true);
    });

    const quickActions = fixture.debugElement.queryAll(By.css('.quick-action'));
    expect(quickActions).toHaveLength(HELP_ACTIONS.length);
  });

  it('opens an article from the documentation home and updates the URL fragment', () => {
    const targetSection = HELP_SECTIONS[2];
    component.openSection(targetSection.id);
    fixture.detectChanges();

    expect(component.selectedSectionId()).toBe(targetSection.id);
    expect(component.isArticleOpen()).toBe(true);
    expect(window.location.hash).toBe(`#${targetSection.id}`);

    const selectedTitle = fixture.debugElement.query(By.css('#help-section-content mat-card-title'))?.nativeElement as HTMLElement | undefined;
    expect(selectedTitle?.textContent).toContain(targetSection.title);
  });

  it('returns from an article to the documentation home', () => {
    component.openSection('uploads-and-imports');
    component.returnToHelpCenter();
    fixture.detectChanges();

    expect(component.isArticleOpen()).toBe(false);
    expect(component.selectedSectionId()).toBeNull();
    expect(window.location.hash).toBe('');
    expect(fixture.debugElement.query(By.css('.topic-grid'))).toBeTruthy();
  });

  it('searches documentation by title and opens the matching guide', () => {
    component.onSearchQueryChange('connected services');
    fixture.detectChanges();

    expect(component.searchResults()[0]?.id).toBe('service-connections');
    expect(fixture.debugElement.queryAll(By.css('.search-result'))).not.toHaveLength(0);

    component.openSection('service-connections');
    fixture.detectChanges();

    expect(component.selectedSection().title).toBe('Connected Services');
    expect(component.hasSearchQuery()).toBe(false);
  });

  it('opens the dedicated Training analysis guide from search', () => {
    component.onSearchQueryChange('historical benchmark');
    fixture.detectChanges();

    expect(component.searchResults().map(section => section.id)).toContain('training-analysis');

    component.openSection('training-analysis');
    fixture.detectChanges();

    expect(component.selectedSection().title).toBe('Training Analysis');
  });

  it('opens the Activity Calendar guide from search', () => {
    component.onSearchQueryChange('duration-scaled activity circles');
    fixture.detectChanges();

    expect(component.searchResults().map(section => section.id)).toContain('activity-calendar');

    component.openSection('activity-calendar');
    fixture.detectChanges();

    expect(component.selectedSection().title).toBe('Activity Calendar');
  });

  it('clears an active search when returning to all documentation', () => {
    component.openSection('plans-and-billing');
    component.onSearchQueryChange('billing');
    fixture.detectChanges();

    component.returnToHelpCenter();
    fixture.detectChanges();

    expect(component.hasSearchQuery()).toBe(false);
    expect(fixture.debugElement.query(By.css('.topic-grid'))).toBeTruthy();
  });

  it('renders grounded chat and privacy guidance in the Assistant article', async () => {
    component.openSection('ai-insights');

    for (let attempt = 0; attempt < 20; attempt += 1) {
      fixture.detectChanges();

      if (component.renderedSectionContent()['ai-insights']) {
        break;
      }

      await new Promise(resolve => setTimeout(resolve, 10));
    }

    const sectionCopy = fixture.debugElement.query(By.css('#help-section-content .section-copy'))?.nativeElement as HTMLElement | undefined;
    expect(sectionCopy?.innerHTML).toContain('Every current answer must use at least one verified Quantified Self tool result');
    expect(sectionCopy?.innerHTML).toContain('latest six completed turns');
    expect(sectionCopy?.innerHTML).toContain('keeps the pending question visible');
    expect(sectionCopy?.innerHTML).toContain('safely resends the same request ID');
    expect(sectionCopy?.innerHTML).toContain('different signed-in account cannot restore');
    expect(sectionCopy?.innerHTML).toContain('coordinate-free by default');
    expect(sectionCopy?.innerHTML).toContain('Precise activity locations');
    expect(sectionCopy?.innerHTML).toContain('Assistant maps have their own saved style');
    expect(sectionCopy?.innerHTML).toContain('switch between Default, Satellite, and Outdoors in place');
    expect(sectionCopy?.innerHTML).toContain('displayed geographic area to Mapbox');
    expect(sectionCopy?.innerHTML).toContain('Saved-route bounds, route geometry, route waypoints');
    expect(sectionCopy?.innerHTML).toContain('becomes unavailable about <strong>seven days</strong>');
    expect(sectionCopy?.innerHTML).toContain('at most four extra minutes');
    expect(sectionCopy?.innerHTML).toContain('deletes the expired record asynchronously');
  });

  it('keeps routes and email links in the current context while opening web links in a new tab', () => {
    component.openSection('getting-started');
    fixture.detectChanges();

    const loginLink = fixture.debugElement
      .queryAll(By.css('a'))
      .find(node => node.nativeElement.textContent.includes('Login'));

    expect(loginLink?.attributes['href']).toContain('/login');
    expect(loginLink?.attributes['target']).toBeUndefined();

    const emailLink = fixture.debugElement
      .queryAll(By.css('a'))
      .find(node => node.nativeElement.textContent.includes('Email Support'));

    expect(emailLink?.attributes['href']).toContain('mailto:');
    expect(emailLink?.attributes['target']).toBeUndefined();
    expect(emailLink?.attributes['rel']).toBeUndefined();

    component.returnToHelpCenter();
    fixture.detectChanges();

    const quickEmailLink = fixture.debugElement
      .queryAll(By.css('.quick-action'))
      .find(node => node.nativeElement.textContent.includes('Email Support'));

    expect(quickEmailLink?.attributes['href']).toContain('mailto:');
    expect(quickEmailLink?.attributes['target']).toBeUndefined();
    expect(quickEmailLink?.attributes['rel']).toBeUndefined();

    const bugLink = fixture.debugElement
      .queryAll(By.css('.quick-action'))
      .find(node => node.nativeElement.textContent.includes('Report a Bug'));

    expect(bugLink?.attributes['href']).toContain('github.com/jimmykane/quantified-self/issues');
    expect(bugLink?.attributes['target']).toBe('_blank');
    expect(bugLink?.attributes['rel']).toBe('noopener noreferrer');

    component.openSection('training-analysis');
    fixture.detectChanges();

    const sectionEmailLink = fixture.debugElement
      .queryAll(By.css('.section-link'))
      .find(node => node.nativeElement.textContent.includes('Email Training Feedback'));

    expect(sectionEmailLink?.attributes['href']).toContain('mailto:');
    expect(sectionEmailLink?.attributes['target']).toBeUndefined();
    expect(sectionEmailLink?.attributes['rel']).toBeUndefined();
  });

  it('opens the article selected by a URL fragment on initial render', async () => {
    const targetId = HELP_SECTIONS[2].id;
    window.history.replaceState(null, '', `/help#${targetId}`);
    const secondFixture = TestBed.createComponent(HelpPageComponent);
    const secondComponent = secondFixture.componentInstance;
    secondFixture.detectChanges();
    await secondFixture.whenStable();

    expect(secondComponent.selectedSectionId()).toBe(targetId);
    expect(secondComponent.isArticleOpen()).toBe(true);

    secondFixture.destroy();
    window.history.replaceState(null, '', '/help');
  });
});

describe('Help article routing', () => {
  beforeEach(async () => {
    window.history.replaceState(null, '', '/help');
    const aliases = routes.filter(route => route.path?.startsWith('help/'));
    await TestBed.configureTestingModule({
      imports: [HelpPageComponent, NoopAnimationsModule],
      providers: [
        provideRouter([...aliases, { path: 'help', component: HelpPageComponent }]),
        { provide: SessionPresentationService, useValue: { ready: signal(true) } },
        { provide: AppHapticsService, useValue: { selection: vi.fn() } },
      ],
    }).compileComponents();
  });

  it('opens direct topic aliases and updates the article when Help is reused', async () => {
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl('/help/getting-started', HelpPageComponent);
    expect(TestBed.inject(Router).url).toBe('/help#getting-started');
    expect(component.selectedSectionId()).toBe('getting-started');
    const reused = await harness.navigateByUrl('/help/plans-billing', HelpPageComponent);
    expect(reused).toBe(component);
    expect(TestBed.inject(Router).url).toBe('/help#plans-and-billing');
    expect(component.selectedSectionId()).toBe('plans-and-billing');
    await harness.navigateByUrl('/help#getting-started?source=guide', HelpPageComponent);
    expect(component.selectedSectionId()).toBe('getting-started');
    await harness.navigateByUrl('/help#unknown-topic', HelpPageComponent);
    expect(component.isArticleOpen()).toBe(false);
    await harness.navigateByUrl('/help#getting-started', HelpPageComponent);
    expect(component.selectedSectionId()).toBe('getting-started');
    await harness.navigateByUrl('/help', HelpPageComponent);
    expect(component.isArticleOpen()).toBe(false);
  });
});
