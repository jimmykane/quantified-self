// The same routes and metadata drive the static build and in-page navigation.
const portalOrigin = 'https://developers.quantified-self.io';

const pages = {
  platform: {
    title: 'Fitness data via MCP | Quantified Self for Developers',
    description: 'Query workouts, training metrics and sleep data through MCP with each user’s consent. Try the playground or preview agent-to-agent analysis.',
  },
  playground: {
    title: 'Fitness MCP playground | Quantified Self',
    description: 'Run sample MCP queries on synthetic workouts. Inspect JSON, chart heart rate and power, and test permissions without connecting an account.',
  },
  a2a: {
    title: 'Agent-to-agent workout analysis preview | Quantified Self',
    description: 'Try a simulated A2A workflow using sample workouts. Compare two activities or find a peak lap, then inspect the report and download the request and response.',
  },
  partners: {
    title: 'MCP partner integrations | Quantified Self',
    description: 'Review how MCP integrations handle user consent, fitness data requests and revocation. Production access is by invitation only.',
  },
  catalog: {
    title: 'MCP tool catalog and permissions | Quantified Self',
    description: 'Search read-only MCP tools for activities, routes, sleep and training. Check the permissions each tool needs and try examples in the playground.',
  },
  docs: {
    title: 'Chart workout data with MCP | Quantified Self',
    description: 'Plot heart rate and power from a sample workout using MCP and JavaScript. Try the public playground or request an invitation for production access.',
  },
  security: {
    title: 'MCP security and data handling | Quantified Self',
    description: 'Review how Quantified Self handles OAuth permissions, EU data storage, access revocation and partner retention of fitness data.',
  },
};

function pagePath(view) {
  return view === 'platform' ? '/' : '/' + view;
}

function pageUrl(view) {
  return location.protocol === 'file:' ? '#' + view : pagePath(view);
}

function currentView() {
  const legacy = location.hash.slice(1);

  if (Object.hasOwn(pages, legacy)) {
    if (location.protocol !== 'file:') history.replaceState(null, '', pagePath(legacy) + location.search);

    return legacy;
  }

  const path = location.pathname.slice(1).replace(/\/$/, '');

  return Object.hasOwn(pages, path) ? path : 'platform';
}

function updateMetadata(view) {
  const { title, description } = pages[view];
  const url = portalOrigin + pagePath(view);
  document.title = title;
  $('link[rel="canonical"]').href = url;
  $('meta[name="description"]').content = description;
  $('meta[property="og:title"]').content = title;
  $('meta[property="og:description"]').content = description;
  $('meta[property="og:url"]').content = url;
  $('script[type="application/ld+json"]').textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': view === 'catalog' ? 'CollectionPage' : 'WebPage',
    url,
    name: title,
    description,
    isPartOf: { '@type': 'WebSite', name: 'Quantified Self for Developers', url: portalOrigin + '/' },
  });
}

// Each built page contains one active section. Restore the others for instant
// navigation without discarding in-memory playground state.
const otherViews = document.querySelector('#other-views');

if (otherViews) {
  document.querySelector('main').append(otherViews.content);
  otherViews.remove();
}

for (const anchor of document.querySelectorAll('a[href^="#"]')) {
  const view = anchor.hash.slice(1);

  if (Object.hasOwn(pages, view)) anchor.href = pageUrl(view);
}
