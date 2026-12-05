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
        if (e.key === "Escape") setOpen(false);
    });

    var links = {};
    nav.querySelectorAll("a.nav-link").forEach(function (a) {
        links[a.getAttribute("href").slice(1)] = a;
    });
    if (!("IntersectionObserver" in window)) return;
    var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            Object.keys(links).forEach(function (id) {
                links[id].classList.toggle("active", id === entry.target.id);
            });
        });
    }, { rootMargin: "-45% 0px -50% 0px" });
    document.querySelectorAll("main > section[id]").forEach(function (s) {
        observer.observe(s);
    });
});
