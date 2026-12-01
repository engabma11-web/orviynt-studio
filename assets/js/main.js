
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
    projectForm.addEventListener("submit", (event) => {
      event.preventDefault();

      if (!projectForm.reportValidity()) return;

      const formData = new FormData(projectForm);

      const name = String(formData.get("name") || "").trim();
      const email = String(formData.get("email") || "").trim();
      const business = String(formData.get("business") || "").trim();
      const projectType = String(formData.get("project_type") || "").trim();
      const budget = String(formData.get("budget") || "Not specified").trim();
      const details = String(formData.get("details") || "").trim();

      const subject = `New project enquiry from ${name}`;

      const body = [
        "New project enquiry",
        "",
        `Name: ${name}`,
        `Email: ${email}`,
        `Business: ${business || "Not provided"}`,
        `Project type: ${projectType}`,
        `Estimated budget: ${budget}`,
        "",
        "Project details:",
        details
      ].join("\n");

      const mailto =
        "mailto:orviynt.studio@gmail.com" +
        "?subject=" + encodeURIComponent(subject) +
        "&body=" + encodeURIComponent(body);

      const status = document.getElementById("form-status");

      if (status) {
        status.textContent =
          "Your email application should open with the project details. Please review and send the email.";
      }

      window.location.href = mailto;
    });
  }
});
