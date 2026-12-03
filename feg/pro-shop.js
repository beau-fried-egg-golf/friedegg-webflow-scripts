/*
 * Homepage Pro Shop sections — live products from Shopify.
 *
 * Fills two Webflow components on the homepage:
 *   • Section / Pro Shop Latest       → [data-proshop="latest"]       (swiper-wrapper inside a related-section)
 *   • Section / Pro Shop Photography  → [data-proshop="photography"]  (big photo + thumbnails; prints in PHOTO_HANDLES)
 * Each target names its Shopify collection in data-collection (e.g. "new-arrivals", "prints").
 *
 * Latest can be overridden from the admin (Pro Shop › Homepage, table public.proshop_homepage):
 * the team's picked products in their order, and a heading in place of "Latest". Read through
 * the public RPC proshop_homepage_public(). Nothing picked, every pick sold out, or the RPC slow /
 * unreachable → New Arrivals and "Latest", exactly as before.
 *
 * And the prints ribbon on the Courses Template → [data-proshop="course"] (see initCourse).
 *
 * Reads the Pro Shop's public collection JSON (no key; Shopify sends Access-Control-Allow-Origin: *).
 * Cards reuse the site's article-card classes, so Webflow styles drive the look.
 * If Shopify fails or a collection is empty, that section hides itself. A section missing from the
 * page (instance deleted in the Designer) is simply skipped.
 */
(function () {
  'use strict';

  var SHOP = 'https://proshop.thefriedegg.com';
  var UTM = 'utm_source=thefriedegg&utm_medium=homepage&utm_campaign=pro_shop_section';
  var LATEST_COUNT = 10;
  // Admin overrides (prod Supabase; the publishable key is public by design). A test page can set
  // window.FEG_PROSHOP_SETTINGS = { url, key } before this script to read another project.
  var SETTINGS = window.FEG_PROSHOP_SETTINGS || {
    url: 'https://jbkitzhtzblqvqkuwskg.supabase.co',
    key: 'sb_publishable_VcNGhlK7XY1krClBfTS0ag_TE2YkrBc'
  };
  var SETTINGS_TIMEOUT_MS = 2500;
  var PHOTO_COUNT = 5;
  var COURSE_COUNT = 8;
  // Hand-picked prints that all share one shape (5464x3070, or St Andrews' 5272x2962, which
  // differs by 0.03px at full width), so the Photography frame never changes height when switching
  // prints. Swap a handle only for a print with the same shape (width / height = 1.780).
  var PHOTO_HANDLES = [
    'st-andrews-the-old-course-no-16',
    'the-12th-at-whistling-straits',
    'behind-the-7th-green-at-prairie-dunes',
    'the-9th-green-at-erin-hills',
    'streamsong-blues-7th'
  ];

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(n) {
    return '$' + n.toFixed(2);
  }

  function sized(src, width) {
    return src + (src.indexOf('?') > -1 ? '&' : '?') + 'width=' + width;
  }

  // Webflow image elements carry a default asset with srcset/sizes; drop those so the Shopify
  // photo actually replaces it.
  function setImage(img, src, alt) {
    if (!img) return;
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    img.src = src;
    img.alt = alt;
  }

  function productUrl(handle, utm) {
    return SHOP + '/products/' + encodeURIComponent(handle) + '?' + (utm || UTM);
  }

  // Available, photographed, non-gift-card products in the collection's own order.
  function loadCollection(handle, count) {
    var url = SHOP + '/collections/' + encodeURIComponent(handle) + '/products.json?limit=' + Math.max(count * 3, 30);
    return fetch(url, { credentials: 'omit' })
      .then(function (r) {
        if (!r.ok) throw new Error('Shopify ' + r.status);
        return r.json();
      })
      .then(function (data) {
        var out = [];
        (data.products || []).some(function (p) {
          if (p.product_type === 'Gift Cards' || !p.images || !p.images.length) return false;
          var available = p.variants.filter(function (v) { return v.available; });
          if (!available.length) return false;
          var prices = available.map(function (v) { return parseFloat(v.price); });
          var low = Math.min.apply(null, prices);
          var compare = Math.max.apply(null, p.variants.map(function (v) { return parseFloat(v.compare_at_price) || 0; }));
          out.push({
            title: p.title,
            handle: p.handle,
            image: p.images[0].src,
            price: low,
            varies: prices.some(function (x) { return x !== low; }),
            compare: compare > low ? compare : null,
            membersOnly: (p.tags || []).indexOf('FEGC Shop') > -1
          });
          return out.length >= count;
        });
        return out;
      });
  }

  // Specific products, in the given order, via the per-product endpoint (prices in cents).
  // Sold-out or removed products are skipped.
  function loadProducts(handles) {
    return Promise.all(handles.map(function (h) {
      return fetch(SHOP + '/products/' + encodeURIComponent(h) + '.js', { credentials: 'omit' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    })).then(function (products) {
      return products.filter(function (p) {
        return p && p.available && p.images && p.images.length;
      }).map(function (p) {
        var prices = p.variants.filter(function (v) { return v.available; }).map(function (v) { return v.price / 100; });
        var low = Math.min.apply(null, prices);
        var compare = Math.max.apply(null, p.variants.map(function (v) { return (v.compare_at_price || 0) / 100; }));
        return {
          title: p.title,
          handle: p.handle,
          image: (p.images[0].indexOf('//') === 0 ? 'https:' : '') + p.images[0],
          price: low,
          varies: prices.some(function (x) { return x !== low; }),
          compare: compare > low ? compare : null,
          membersOnly: (p.tags || []).indexOf('FEGC Shop') > -1
        };
      });
    });
  }

  // The admin's homepage settings, or null (not set, slow, or unreachable). Fetched once per page.
  var settingsPromise = null;
  function loadSettings() {
    if (settingsPromise) return settingsPromise;
    var request = fetch(SETTINGS.url + '/rest/v1/rpc/proshop_homepage_public', {
      method: 'POST',
      credentials: 'omit',
      headers: { apikey: SETTINGS.key, 'Content-Type': 'application/json' },
      body: '{}'
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
    var timeout = new Promise(function (resolve) { setTimeout(function () { resolve(null); }, SETTINGS_TIMEOUT_MS); });
    settingsPromise = Promise.race([request, timeout]);
    return settingsPromise;
  }

  function hideSection(el) {
    var section = el.closest('section') || el;
    section.style.display = 'none';
  }

  // ---------- Latest ----------

  function clickable(url, label) {
    return '<div class="g_clickable_wrap u-cover-absolute u-radius-inherit u-zindex-3">' +
      '<a target="_blank" rel="noopener" href="' + esc(url) + '" class="g_clickable_link u-cover-absolute u-radius-inherit u-display-block w-inline-block">' +
      '<span class="g_clickable_text u-sr-only">' + esc(label) + '</span></a></div>';
  }

  function productCard(p, url, info) {
    var tags = '';
    if (p.compare) {
      tags += '<div data-radius="tiny" class="g_article_tag_wrap u-bg-maroon u-color-primary">' +
        '<div class="g_article_tag_text u-text-style-tiny u-text-transform-uppercase u-weight-medium">Sale</div></div>';
    }
    if (p.membersOnly) {
      tags += '<div data-radius="round" class="g_article_tag_wrap u-bg-orange u-color-black">' +
        '<div class="g_article_tag_text u-text-style-tiny u-text-transform-uppercase u-weight-medium">Members only</div></div>';
    }
    return '<div class="g_article_wrap u-gap-gutter">' +
      '<div data-hover="visual-scale" class="g_article_visual_wrap u-visual-wrap u-radius-small">' +
        clickable(url, p.title) +
        '<img src="' + esc(sized(p.image, 640)) + '" loading="lazy" alt="' + esc(p.title) + '" class="g_article_visual u-cover-absolute">' +
      '</div>' +
      '<div class="g_article_body_wrap u-vflex-left-between u-gap-row-6"><div class="g_article_body u-vflex-left-top u-gap-row-gutter">' +
        (tags ? '<div class="g_article_tag_list u-hflex-left-center u-gap-3 u-hflex-wrap">' + tags + '</div>' : '') +
        '<div data-wf--article-heading-link--size="medium" class="g_article_heading_wrap u-text-style-h4 w-variant-4b7f610e-ca0c-31e1-ceac-9256eeef68d6">' +
          '<h3 class="g_article_heading u-line-clamp-3">' + esc(p.title) + '</h3>' + clickable(url, p.title) +
        '</div>' +
      '</div>' +
      '<div class="g_article_cta"><div class="g_article_info_wrap u-hflex-left-center u-hflex-wrap">' + info + '</div></div>' +
      '</div></div>';
  }

  function productSlide(p) {
    var info = '<div class="g_article_info_text u-text-style-small">' + (p.varies ? 'From ' : '') + money(p.price) + '</div>';
    if (p.compare) {
      info += '<div class="g_article_info_circle"></div>' +
        '<div class="g_article_info_text u-text-style-small"><s>' + money(p.compare) + '</s></div>';
    }
    return '<div role="listitem" class="related_swiper_slide swiper-slide">' + productCard(p, productUrl(p.handle), info) + '</div>';
  }

  // The site's initRelatedSwipers (in the All Articles / Events embeds) usually initialises the
  // swiper before products arrive; refresh it. If it never ran, start one with the same settings.
  function refreshSwiper(list) {
    if (!list) return;
    var section = list.closest('[data-swiper="related-section"]');
    var wrap = list.closest('.swiper');
    if (!section || !wrap) return;
    if (section.swiperInstance) {
      section.swiperInstance.update();
      return;
    }
    if (wrap.swiper) {
      wrap.swiper.update();
      return;
    }
    if (typeof window.Swiper !== 'function') return;
    section.swiperInstance = new window.Swiper(wrap, {
      slidesPerView: 'auto',
      spaceBetween: 20,
      grabCursor: true,
      speed: 600,
      slideActiveClass: 'is-active',
      mousewheel: { forceToAxis: true },
      keyboard: { enabled: true, onlyInViewport: true },
      navigation: {
        nextEl: section.querySelector('[data-swiper-arrow^="related-next"]'),
        prevEl: section.querySelector('[data-swiper-arrow^="related-prev"]')
      },
      breakpoints: {
        0: { slidesPerView: 1, spaceBetween: 16 },
        480: { slidesPerView: 'auto', spaceBetween: 20 }
      }
    });
  }

  function initLatest(list) {
    var collection = list.getAttribute('data-collection') || 'new-arrivals';
    loadSettings()
      .then(function (settings) {
        var section = list.closest('section') || document;
        var heading = section.querySelector('.related_header_wrap .g_eyebrow_text');
        if (heading && settings && typeof settings.latest_heading === 'string' && settings.latest_heading) {
          heading.textContent = settings.latest_heading;
        }
        var handles = settings && Array.isArray(settings.handles) ? settings.handles.slice(0, 20) : [];
        if (!handles.length) return loadCollection(collection, LATEST_COUNT);
        // Only the team's picks, in their order; if none of them can be shown, New Arrivals.
        return loadProducts(handles).then(function (picked) {
          return picked.length ? picked : loadCollection(collection, LATEST_COUNT);
        });
      })
      .then(function (products) {
        if (!products.length) return hideSection(list);
        list.innerHTML = products.map(productSlide).join('');
        refreshSwiper(list);
      })
      .catch(function () { hideSection(list); });
  }

  // ---------- Photography ----------

  function initPhotography(root) {
    var main = root.querySelector('.proshop_photo_img');
    var expand = root.querySelector('.proshop_photo_expand');
    var card = root.querySelector('.proshop_photo_card');
    var thumb = root.querySelector('.proshop_photo_thumb');
    var title = root.querySelector('.proshop_photo_title');
    var price = root.querySelector('.proshop_photo_price');
    var dots = root.querySelector('.proshop_photo_thumbs');
    var template = dots && dots.querySelector('.proshop_photo_dot');
    if (!main || !card || !dots || !template) return;
    main.removeAttribute('loading');

    loadProducts(PHOTO_HANDLES)
      .then(function (picked) {
        // Only fall back to the collection's first prints if most of the picks are gone.
        return picked.length >= 3 ? picked : loadCollection(root.getAttribute('data-collection') || 'prints', PHOTO_COUNT);
      })
      .then(function (prints) {
        if (!prints.length) return hideSection(root);
        [expand, card].forEach(function (a) {
          if (!a) return;
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noopener');
        });
        if (expand) expand.setAttribute('aria-label', 'Open this print in the Pro Shop');

        dots.innerHTML = '';
        var buttons = prints.map(function (p, i) {
          var dot = template.cloneNode(true);
          dot.setAttribute('role', 'button');
          dot.setAttribute('tabindex', '0');
          dot.setAttribute('aria-label', 'Show ' + p.title);
          setImage(dot.querySelector('img'), sized(p.image, 160), '');
          dot.addEventListener('click', function () { show(i); });
          dot.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              show(i);
            }
          });
          dots.appendChild(dot);
          return dot;
        });

        function show(i) {
          var p = prints[i];
          setImage(main, sized(p.image, 1600), p.title);
          setImage(thumb, sized(p.image, 240), '');
          if (title) title.textContent = p.title;
          if (price) price.textContent = (p.varies ? 'From ' : '') + money(p.price);
          card.href = productUrl(p.handle);
          if (expand) expand.href = productUrl(p.handle);
          buttons.forEach(function (b, j) {
            b.classList.toggle('is-active', j === i); // border colour per breakpoint lives in Webflow
            b.setAttribute('aria-pressed', j === i ? 'true' : 'false');
          });
        }

        show(0);
        // Warm the cache so switching prints is instant.
        prints.slice(1).forEach(function (p) {
          var pre = new Image();
          pre.src = sized(p.image, 1600);
        });
      })
      .catch(function () { hideSection(root); });
  }

  // ---------- Course profile prints ----------
  // A Related Courses-style ribbon on the Courses Template ([data-proshop="course"]): Global / Eyebrow,
  // Btn / Main "Explore All" (link bound to the course's Pro Shop URL field), arrows, and a
  // related_swiper. Cards copy the Related Courses card markup. The ribbon stays hidden (page head CSS)
  // until the URL names a collection with prints, then gets .is-ready.

  // "https://proshop.thefriedegg.com/collections/<handle>" → "<handle>"; anything else → null.
  function collectionHandle(href) {
    var m = /^https?:\/\/proshop\.thefriedegg\.com\/collections\/([^/?#]+)/.exec(href || '');
    return m ? decodeURIComponent(m[1]) : null;
  }

  // Prints start at a whole-dollar size, so "From $36" reads better than "From $36.00".
  function fromPrice(n) {
    return 'From $' + (n % 1 ? n.toFixed(2) : String(n));
  }

  function courseSlide(p, url, allUrl) {
    return '<div role="listitem" class="related_swiper_slide swiper-slide"><div class="g_article_wrap u-gap-gutter">' +
      '<div data-hover="visual-scale" class="g_article_visual_wrap u-visual-wrap u-radius-small">' +
        clickable(url, p.title) +
        '<img src="' + esc(sized(p.image, 800)) + '" loading="lazy" alt="' + esc(p.title) + '" class="g_article_visual u-cover-absolute">' +
      '</div>' +
      '<div class="g_article_body_wrap u-vflex-left-between u-gap-row-6 u-flex-grow"><div class="g_article_body u-vflex-left-top u-gap-row-gutter">' +
        '<div data-radius="round" data-wf--article-tag--style="yellow" class="g_article_tag_wrap">' +
          '<div class="g_article_tag_text u-text-style-tiny u-text-transform-uppercase u-weight-medium">Prints</div>' +
          clickable(allUrl, 'Prints') +
        '</div>' +
        '<div data-wf--article-heading-link--size="medium" class="g_article_heading_wrap u-text-style-h4 w-variant-4b7f610e-ca0c-31e1-ceac-9256eeef68d6">' +
          '<h3 class="g_article_heading u-line-clamp-3">' + esc(p.title) + '</h3>' + clickable(url, p.title) +
        '</div>' +
      '</div>' +
      '<div class="g_article_info_wrap u-hflex-left-center u-hflex-wrap">' +
        '<div class="g_article_info_text u-text-style-small">' + fromPrice(p.price) + '</div>' +
      '</div></div></div></div>';
  }

  function initCourse(root) {
    var explore = root.querySelector('.related_header_nav_wrap a');
    var list = root.querySelector('.related_swiper_list');
    var eyebrow = root.querySelector('.g_eyebrow_text');
    var handle = explore && collectionHandle(explore.getAttribute('href'));
    if (!handle || !list) return;
    var slug = location.pathname.split('/').filter(Boolean).pop() || '';
    var utm = 'utm_source=thefriedegg&utm_medium=course_profile&utm_campaign=course_prints&utm_content=' + encodeURIComponent(slug);
    var allUrl = SHOP + '/collections/' + encodeURIComponent(handle) + '?' + utm;

    loadCollection(handle, COURSE_COUNT)
      .then(function (prints) {
        if (!prints.length) return;
        list.innerHTML = prints.map(function (p) {
          return courseSlide(p, productUrl(p.handle, utm), allUrl);
        }).join('');
        explore.href = allUrl;
        explore.setAttribute('target', '_blank');
        explore.setAttribute('rel', 'noopener');
        // The eyebrow is bound to the course name in Webflow; "Lahinch Golf Club (Old Course) Prints".
        if (eyebrow && !/ prints$/i.test(eyebrow.textContent)) eyebrow.textContent = eyebrow.textContent.trim() + ' Prints';
        root.classList.add('is-ready');
        refreshSwiper(list);
      })
      .catch(function () {});
  }

  // Targets are found by data attribute when present, otherwise by the classes the Webflow
  // components publish (headless attribute writes on these elements did not persist).
  function targets(attrSelector, fallbackSelector) {
    var found = document.querySelectorAll(attrSelector);
    return found.length ? found : document.querySelectorAll(fallbackSelector);
  }

  function boot() {
    targets('[data-proshop="latest"]', '[data-proshop-section="latest"] .related_swiper_list').forEach(initLatest);
    targets('[data-proshop="photography"]', '[data-proshop-section="photography"] .proshop_photo').forEach(initPhotography);
    document.querySelectorAll('[data-proshop="course"]').forEach(initCourse);
    // The static category rail has no data-swiper="related" tag, so the site's init skips it.
    document.querySelectorAll('.proshop_cat_card').forEach(function (card, i) {
      if (i === 0) refreshSwiper(card.closest('.related_swiper_list'));
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
