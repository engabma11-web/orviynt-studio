
document.addEventListener("DOMContentLoaded", () => {
  const menuButton = document.querySelector(".menu-toggle");
  const navigation = document.querySelector(".main-nav");

  if (menuButton && navigation) {
    menuButton.addEventListener("click", () => {
      const isOpen = navigation.classList.toggle("is-open");
      menuButton.setAttribute("aria-expanded", String(isOpen));
      menuButton.setAttribute(
        "aria-label",
        isOpen ? "Close navigation" : "Open navigation"
      );
    });

    navigation.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        navigation.classList.remove("is-open");
        menuButton.setAttribute("aria-expanded", "false");
      });
    });

    document.addEventListener("click", (event) => {
      if (
        !navigation.contains(event.target) &&
        !menuButton.contains(event.target)
      ) {
        navigation.classList.remove("is-open");
        menuButton.setAttribute("aria-expanded", "false");
      }
    });
  }

  const yearElement = document.getElementById("current-year");
  if (yearElement) {
    yearElement.textContent = new Date().getFullYear();
  }

  const projectForm = document.getElementById("project-form");

  if (projectForm) {
    projectForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      if (!projectForm.reportValidity()) return;

      const status = document.getElementById("form-status");
      const submitButton = projectForm.querySelector('button[type="submit"]');
      const isArabic = document.documentElement.lang.toLowerCase().startsWith("ar");
      const endpoint = projectForm.getAttribute("action") || "";

      if (!endpoint || endpoint.includes("YOUR_FORM_ID")) {
        if (status) {
          status.textContent = isArabic
            ? "النموذج جاهز، لكن يجب ربطه بحساب Formspree أولاً. سنكمل إعداد الاتصال قبل تفعيله."
            : "The form is ready, but it needs your Formspree form ID before it can send enquiries. Complete the connection setup to activate it.";
        }
        return;
      }

      const originalButtonText = submitButton ? submitButton.textContent : "";
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = isArabic ? "جارٍ إرسال الطلب..." : "Sending enquiry...";
      }
      if (status) {
        status.textContent = isArabic ? "جارٍ إرسال طلبك..." : "Sending your enquiry...";
      }

      const formData = new FormData(projectForm);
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
      } catch (error) {
        if (status) {
          status.textContent = isArabic
            ? "تعذّر إرسال الطلب حالياً. حاول مرة أخرى أو راسلنا مباشرة على orviynt.studio@gmail.com."
            : "We couldn't send your enquiry right now. Please try again or email orviynt.studio@gmail.com directly.";
        }
      } finally {
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = originalButtonText;
        }
      }
    });
  }
});
