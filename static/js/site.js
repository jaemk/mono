// Homepage nav: a drawer on narrow screens, and the link for the section in
// view is marked active. Section links are plain anchors.
document.addEventListener("DOMContentLoaded", function () {
    var nav = document.getElementById("nav");
    var toggle = document.getElementById("nav-toggle");
    var scrim = document.getElementById("scrim");

    function setOpen(open) {
        nav.classList.toggle("open", open);
        scrim.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
    }

    toggle.addEventListener("click", function () {
        setOpen(!nav.classList.contains("open"));
    });
    scrim.addEventListener("click", function () {
        setOpen(false);
    });
    nav.addEventListener("click", function (e) {
        if (e.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
        if (e.key !== "Escape" || !nav.classList.contains("open")) return;
        setOpen(false);
        toggle.focus();
    });

    // The section in view is the last one to have reached the upper part of the
    // window, or the last on the page once there is nothing left to scroll.
    var links = Array.from(nav.querySelectorAll("a.nav-link"));
    function mark() {
        var line = window.innerHeight * 0.3;
        var end = document.documentElement.scrollHeight - window.innerHeight;
        var atEnd = window.scrollY > 0 && window.scrollY >= end - 2;
        var current = links.filter(function (a) {
            var section = document.querySelector(a.getAttribute("href"));
            return atEnd || section.getBoundingClientRect().top <= line;
        }).pop();
        links.forEach(function (a) {
            a.classList.toggle("active", a === current);
        });
    }
    window.addEventListener("scroll", mark, { passive: true });
    window.addEventListener("resize", mark);
    mark();
});
