document.addEventListener("DOMContentLoaded", () => {
  const menuButton = document.querySelector(".menu-toggle");
  const navigation = document.querySelector(".main-nav");

  const closeMenu = () => {
    if (!menuButton || !navigation) return;
    navigation.classList.remove("is-open");
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute(
      "aria-label",
      document.documentElement.lang.toLowerCase().startsWith("ar")
        ? "فتح القائمة"
        : "Open navigation"
    );
  };

  if (menuButton && navigation) {
    menuButton.addEventListener("click", () => {
      const isOpen = navigation.classList.toggle("is-open");
      menuButton.setAttribute("aria-expanded", String(isOpen));
      const isArabic = document.documentElement.lang.toLowerCase().startsWith("ar");
      menuButton.setAttribute(
        "aria-label",
        isOpen
          ? (isArabic ? "إغلاق القائمة" : "Close navigation")
          : (isArabic ? "فتح القائمة" : "Open navigation")
      );
    });

    navigation.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", closeMenu);
    });

    document.addEventListener("click", (event) => {
      if (!navigation.contains(event.target) && !menuButton.contains(event.target)) {
        closeMenu();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeMenu();
    });

    window.addEventListener("resize", () => {
      if (window.matchMedia("(min-width: 701px)").matches) closeMenu();
    });
  }

  const yearElement = document.getElementById("current-year");
  if (yearElement) yearElement.textContent = new Date().getFullYear();

  const serviceSelect = document.getElementById("project-type");
  const requestedService = new URLSearchParams(window.location.search).get("service");
  if (serviceSelect && requestedService) {
    const matchingOption = Array.from(serviceSelect.options).find((option) =>
      option.textContent.toLowerCase().includes(requestedService.toLowerCase())
    );
    if (matchingOption) serviceSelect.value = matchingOption.value;
  }

  const projectForm = document.getElementById("project-form");
  if (!projectForm) return;

  projectForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!projectForm.reportValidity()) return;

    const status = document.getElementById("form-status");
    const submitButton = projectForm.querySelector('button[type="submit"]');
    const isArabic = document.documentElement.lang.toLowerCase().startsWith("ar");
    const endpoint = projectForm.getAttribute("action") || "";
    const formData = new FormData(projectForm);

    if (String(formData.get("_gotcha") || "").trim()) return;

    if (!endpoint || endpoint.includes("YOUR_FORM_ID")) {
      if (status) {
        status.textContent = isArabic
          ? "نموذج التواصل غير مربوط حالياً. يمكنك مراسلتنا مباشرة عبر البريد الإلكتروني أو واتساب."
          : "The contact form is not connected yet. You can reach us directly by email or WhatsApp.";
      }
      return;
    }

    const originalButtonText = submitButton ? submitButton.textContent : "";
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = isArabic ? "جارٍ إرسال الطلب..." : "Sending enquiry...";
    }
    if (status) status.textContent = isArabic ? "جارٍ إرسال طلبك..." : "Sending your enquiry...";

    const name = String(formData.get("name") || "").trim();
    const email = String(formData.get("email") || "").trim();
    formData.set("_subject", `New ORVIYNT project enquiry from ${name}`);
    formData.set("_replyto", email);
    formData.set("_language", isArabic ? "Arabic" : "English");

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        body: formData,
        headers: { Accept: "application/json" }
      });

      if (!response.ok) {
        let message = "";
        try {
          const result = await response.json();
          message = Array.isArray(result.errors)
            ? result.errors.map((item) => item.message).join(" ")
            : "";
        } catch (_) {}
        throw new Error(message || "Form submission failed");
      }

      projectForm.reset();
      if (status) {
        status.textContent = isArabic
          ? "تم إرسال طلبك بنجاح! سنتواصل معك عبر البريد الإلكتروني."
          : "Your enquiry has been sent successfully. We'll get back to you by email.";
      }
    } catch (_) {
      if (status) {
        status.textContent = isArabic
          ? "تعذّر إرسال الطلب حالياً. حاول مرة أخرى أو راسلنا عبر البريد الإلكتروني أو واتساب."
          : "We couldn't send your enquiry right now. Please try again or contact us by email or WhatsApp.";
      }
    } finally {
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = originalButtonText;
      }
    }
  });
});
