import CssBaseline from "@mui/material/CssBaseline";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { MemoryRouter, Link } from "react-router-dom";
import PageTitle from "./src/components/ui/PageTitle/index.jsx";
import SurfaceCard from "./src/components/ui/SurfaceCard/index.jsx";
import ToastProvider from "./src/components/ui/ToastProvider/index.jsx";
import { Actions, Page } from "./src/pages/Dashboard/style.js";
import { gradients } from "./src/styles/tokens.js";

// The app's main entry creates its theme inline and immediately mounts React.
// Mirror those public provider inputs here, without importing that side effect.
const theme = createTheme({
  palette: {
    mode: "dark",
    primary: { main: "#38BDF8" },
    secondary: { main: "#F59E0B" },
    background: { default: "#0F172A", paper: "#1E293B" },
    text: { primary: "#F9FAFB", secondary: "#9CA3AF" },
    divider: "rgba(148,163,184,0.24)",
  },
  shape: { borderRadius: 12 },
  typography: {
    fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial",
    h4: { fontWeight: 700 },
    h6: { fontWeight: 600 },
    button: { textTransform: "none", fontWeight: 600 },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundColor: "#0F172A",
          color: "#F9FAFB",
          backgroundImage: gradients.appBgOverlay,
          backgroundRepeat: "no-repeat",
          backgroundAttachment: "fixed",
        },
      },
    },
  },
});

export function createRegistration(scenario) {
  return {
    emotionKey: "sprint",
    viewports: [
      { width: 1280, height: 720, label: "Desktop" },
      { width: 390, height: 844, label: "Phone" },
    ],
    config: {
      root: {
        render: ({ children }) => (
          <ThemeProvider theme={theme}>
            <CssBaseline />
            <ToastProvider>
              <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Page>{children}</Page>
              </MemoryRouter>
            </ToastProvider>
          </ThemeProvider>
        ),
      },
      components: {
        PageTitle: {
          label: "Page title",
          fields: { title: { type: "text" }, subtitle: { type: "text" } },
          defaultProps: { title: "Dashboard", subtitle: "Track progress and manage your sprints" },
          render: ({ title, subtitle }) => <PageTitle subtitle={subtitle}>{title}</PageTitle>,
        },
        SurfaceCard: {
          label: "Surface card",
          fields: { links: { type: "slot", allow: ["ReviewLink", "CheckInLink"] } },
          defaultProps: { links: [] },
          render: ({ links: Links }) => (
            <SurfaceCard>
              <Actions>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <Typography variant="h6">Current Sprint: {scenario.sprintName}</Typography>
                  <Links style={{ display: "flex", gap: 8, flexWrap: "wrap" }} />
                </div>
              </Actions>
            </SurfaceCard>
          ),
        },
        ReviewLink: {
          label: "Review link",
          fields: {
            variant: {
              type: "select",
              label: "Button variant",
              options: [
                { label: "Outlined", value: "outlined" },
                { label: "Contained", value: "contained" },
                { label: "Text", value: "text" },
              ],
            },
          },
          defaultProps: { variant: "outlined" },
          render: ({ variant }) => (
            <Button variant={variant} component={Link} to={new URL("/sprint/review", scenario.appUrl).href}>Review</Button>
          ),
        },
        CheckInLink: {
          label: "Check-in link",
          render: () => (
            <Button variant="contained" component={Link} to={new URL("/daily", scenario.appUrl).href}>Daily Check-in</Button>
          ),
        },
      },
    },
  };
}
