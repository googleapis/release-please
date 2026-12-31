# Terraform Module

## Usage

```hcl
module "vpc" {
    source  = "terraform-google-modules/mine/google"
    version = "~> 2.0"
}

module "subnets" {
    source  = "terraform-google-modules/mine/google//modules/subnets"
    version = "~> 1.0"
}
```
