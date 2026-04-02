package ai.openclaw.demo.config;

public class OpenClawFileConfig {
    public Gateway gateway;
    public Agents agents;

    public static class Gateway {
        public Integer port;
        public Auth auth;
    }

    public static class Auth {
        public String mode;
        public String token;
    }

    public static class Agents {
        public Defaults defaults;
    }

    public static class Defaults {
        public Model model;
    }

    public static class Model {
        public String primary;
    }
}
