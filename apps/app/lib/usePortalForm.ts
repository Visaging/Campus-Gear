import { useRef, useState } from "react";

// Both sign-in and authenticated linking must use the choices on the current form.
export function usePortalForm(remember = true) {
  const [form, setForm] = useState({
    id: "", password: "", stayLoggedIn: remember, consent: false,
  });
  const latest = useRef(form);

  function updateForm(changes: Partial<typeof form>) {
    // Invalidate previously captured button handlers before React renders again.
    latest.current = { ...latest.current, ...changes };
    setForm(latest.current);
  }

  function hasCurrentConsent() {
    return form.consent && form === latest.current;
  }

  return { ...form, updateForm, hasCurrentConsent };
}
