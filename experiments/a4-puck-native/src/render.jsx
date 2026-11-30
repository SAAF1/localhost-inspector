import { Render } from "@puckeditor/core";
import { createRoot } from "react-dom/client";
import { createRegistration } from "a4-registration";
import { currentVariant, loadDocument } from "./document.js";

const root = createRoot(document.getElementById("root"));

loadDocument().then(saved => {
  const variant = currentVariant(saved);
  const { config } = createRegistration(saved.basis.scenario);
  root.render(
    <div data-variant={variant.id} data-revision={variant.revision}>
      <Render config={config} data={variant.data} />
    </div>
  );
}).catch(error => {
  root.render(<p role="alert">{error.message}</p>);
});
