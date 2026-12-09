import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import HealthPage from "./pages/HealthPage.js";
import LoginPage from "./pages/LoginPage.js";
import OrgPage from "./pages/OrgPage.js";
import CatalogPage from "./pages/CatalogPage.js";
import SalesPage from "./pages/SalesPage.js";
import NewQuotePage from "./pages/NewQuotePage.js";
import OrderDetailPage from "./pages/OrderDetailPage.js";
import PurchasingPage from "./pages/PurchasingPage.js";
import PurchaseOrderDetailPage from "./pages/PurchaseOrderDetailPage.js";
import ManufacturingPage from "./pages/ManufacturingPage.js";
import DeliveryPage from "./pages/DeliveryPage.js";
import TelemetryPage from "./pages/TelemetryPage.js";
import RecallPage from "./pages/RecallPage.js";
import OfflinePanel from "./pwa/OfflinePanel.js";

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
            <Link to="/sales" className="text-slate-700 hover:text-slate-900">
              Bán hàng
            </Link>
            <Link to="/purchasing" className="text-slate-700 hover:text-slate-900">
              Mua hàng
            </Link>
            <Link to="/manufacturing" className="text-slate-700 hover:text-slate-900">
              Sản xuất
            </Link>
            <Link to="/delivery" className="text-slate-700 hover:text-slate-900">
              Giao hàng &amp; thanh toán
            </Link>
            <Link to="/telemetry" className="text-slate-700 hover:text-slate-900">
              IoT &amp; bảo trì
            </Link>
            <Link to="/recall" className="text-slate-700 hover:text-slate-900">
              Thu hồi &amp; bảo hành
            </Link>
          </nav>
        </header>
        <OfflinePanel />
        <Routes>
          <Route path="/" element={<HealthPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/org" element={<OrgPage />} />
          <Route path="/catalog" element={<CatalogPage />} />
          <Route path="/sales" element={<SalesPage />} />
          <Route path="/sales/quotes/new" element={<NewQuotePage />} />
          <Route path="/sales/orders/:orderId" element={<OrderDetailPage />} />
          <Route path="/purchasing" element={<PurchasingPage />} />
          <Route path="/purchasing/pos/:poId" element={<PurchaseOrderDetailPage />} />
          <Route path="/manufacturing" element={<ManufacturingPage />} />
          <Route path="/delivery" element={<DeliveryPage />} />
          <Route path="/telemetry" element={<TelemetryPage />} />
          <Route path="/recall" element={<RecallPage />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
