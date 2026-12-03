import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import HealthPage from "./pages/HealthPage.js";
import LoginPage from "./pages/LoginPage.js";
import OrgPage from "./pages/OrgPage.js";
import CatalogPage from "./pages/CatalogPage.js";

const queryClient = new QueryClient();

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <header className="border-b border-slate-200 bg-white">
          <nav className="mx-auto flex max-w-3xl flex-wrap items-center gap-4 px-4 py-3 text-sm">
            <Link to="/" className="font-bold text-slate-900">
              FactoryMesh
            </Link>
            <Link to="/" className="text-slate-700 hover:text-slate-900">
              Trang chủ
            </Link>
            <Link to="/login" className="text-slate-700 hover:text-slate-900">
              Đăng nhập
            </Link>
            <Link to="/org" className="text-slate-700 hover:text-slate-900">
              Tổ chức
            </Link>
            <Link to="/catalog" className="text-slate-700 hover:text-slate-900">
              Danh mục
            </Link>
          </nav>
        </header>
        <Routes>
          <Route path="/" element={<HealthPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/org" element={<OrgPage />} />
          <Route path="/catalog" element={<CatalogPage />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
