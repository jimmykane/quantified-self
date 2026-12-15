// The same routes and metadata drive the static build and in-page navigation.
const portalOrigin = 'https://developers.quantified-self.io';

const pages = {
  platform: {
    title: 'Fitness data via MCP | Quantified Self for Developers',
    description: 'Explore workouts, training metrics and sleep data with the Quantified Self MCP server. Try the public playground or request an invite to the partner pilot.',
  },
  playground: {
    title: 'Fitness MCP playground | Quantified Self',
    description: 'Run sample MCP queries on synthetic workouts. Inspect JSON, chart heart rate and power, and test permissions without connecting an account.',
  },
  partners: {
    title: 'MCP partner integrations | Quantified Self',
    description: 'Learn how the invite-only partner pilot works, from user consent to reading fitness data and revoking access. Request an invitation for your team.',
  },
  catalog: {
    title: 'MCP tool catalog and permissions | Quantified Self',
    description: 'Search read-only MCP tools for activities, routes, sleep and training. Check the permissions each tool needs and try examples in the playground.',
  },
  docs: {
    title: 'Connect an MCP client and chart workout data | Quantified Self',
    description: 'Connect a client to Quantified Self over Streamable HTTP, request OAuth permissions and plot heart rate and power from a sample workout in JavaScript.',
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
