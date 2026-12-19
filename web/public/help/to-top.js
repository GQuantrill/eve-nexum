(function () {
  var btn = document.querySelector('.to-top');
  var toc = document.querySelector('.toc');
  function update() {
    var past = toc ? toc.getBoundingClientRect().bottom < 0 : window.scrollY > 600;
    btn.classList.toggle('to-top--shown', past);
    btn.setAttribute('aria-hidden', past ? 'false' : 'true');
    btn.tabIndex = past ? 0 : -1;
  }
  btn.addEventListener('click', function (e) {
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  });
  window.addEventListener('scroll', update, { passive: true });
  update();
})();
